import csv
import json
import os
import re
import secrets
import sqlite3
import uuid
from contextlib import contextmanager
from datetime import timedelta
from functools import wraps

import pymysql
from docx import Document
from dotenv import load_dotenv
from flask import Flask, jsonify, redirect, request, send_from_directory, session
from google import genai
from google.genai import types
from openpyxl import load_workbook
from pypdf import PdfReader
from werkzeug.security import check_password_hash, generate_password_hash

BASE = os.path.dirname(os.path.abspath(__file__))
FRONTEND = os.path.join(os.path.dirname(BASE), "frontend")
UPLOAD_DIR = os.path.join(BASE, "uploads")
SQLITE_DB_PATH = os.path.join(BASE, "knowledge.db")
os.makedirs(UPLOAD_DIR, exist_ok=True)
load_dotenv(os.path.join(BASE, ".env"))

MYSQL_HOST = os.getenv("MYSQL_HOST", "localhost")
MYSQL_PORT = int(os.getenv("MYSQL_PORT", "3306"))
MYSQL_USER = os.getenv("MYSQL_USER", "root")
MYSQL_PASSWORD = os.getenv("MYSQL_PASSWORD", "")
MYSQL_DATABASE = os.getenv("MYSQL_DATABASE", "knowledge_base")
GOOGLE_API_KEY = os.getenv("GOOGLE_API_KEY")
GOOGLE_EMBEDDING_MODEL = os.getenv(
    "GOOGLE_EMBEDDING_MODEL", "gemini-embedding-001"
)
GOOGLE_CHAT_MODEL = os.getenv("GOOGLE_CHAT_MODEL", "gemini-3.5-flash-lite")
DB_MODE = "mysql"

CHUNK_SIZE = 1000   # characters per chunk
OVERLAP = 100       # characters shared between neighbouring chunks
EMBEDDING_DIMENSIONS = 384
PREVIEW_ROWS = 500      # rows shown per sheet in the Excel preview
PREVIEW_COLUMNS = 50    # columns shown per sheet in the Excel preview

# extension -> type key used by the front end
TYPES = {".pdf": "pdf", ".docx": "word", ".xlsx": "excel", ".csv": "excel"}

app = Flask(__name__)
app.config["MAX_CONTENT_LENGTH"] = 50 * 1024 * 1024  # 50 MB per request
app.config.update(
    SECRET_KEY=os.getenv("FLASK_SECRET_KEY") or secrets.token_hex(32),
    SESSION_COOKIE_HTTPONLY=True,
    SESSION_COOKIE_SAMESITE="Lax",
    SESSION_COOKIE_SECURE=os.getenv("SESSION_COOKIE_SECURE", "false").lower() == "true",
    PERMANENT_SESSION_LIFETIME=timedelta(days=7),
)


def mysql_connection(include_database=True):
    options = {
        "host": MYSQL_HOST,
        "port": MYSQL_PORT,
        "user": MYSQL_USER,
        "password": MYSQL_PASSWORD,
        "charset": "utf8mb4",
        "cursorclass": pymysql.cursors.DictCursor,
    }
    if include_database:
        options["database"] = MYSQL_DATABASE
    return pymysql.connect(**options)


@contextmanager
def db():
    if DB_MODE == "sqlite":
        conn = sqlite3.connect(SQLITE_DB_PATH)
        conn.row_factory = sqlite3.Row
        try:
            yield SQLiteCursor(conn.cursor())
            conn.commit()
        except Exception:
            conn.rollback()
            raise
        finally:
            conn.close()
        return

    conn = mysql_connection()
    try:
        with conn.cursor() as cursor:
            yield MySQLCursor(cursor)
        conn.commit()
    except Exception:
        conn.rollback()
        raise
    finally:
        conn.close()


class SQLiteCursor:
    def __init__(self, cursor):
        self.cursor = cursor

    def execute(self, sql, params=None):
        sql = sql.replace("%s", "?")
        if params is None:
            self.cursor.execute(sql)
        else:
            self.cursor.execute(sql, params)
        return self

    def executemany(self, sql, params):
        self.cursor.executemany(sql.replace("%s", "?"), params)
        return self

    def fetchone(self):
        return self.cursor.fetchone()

    def fetchall(self):
        return self.cursor.fetchall()

    @property
    def lastrowid(self):
        return self.cursor.lastrowid


class MySQLCursor:
    def __init__(self, cursor):
        self.cursor = cursor

    def execute(self, sql, params=None):
        if params is None:
            self.cursor.execute(sql)
        else:
            self.cursor.execute(sql, params)
        return self

    def executemany(self, sql, params):
        self.cursor.executemany(sql, params)
        return self

    def fetchone(self):
        return self.cursor.fetchone()

    def fetchall(self):
        return self.cursor.fetchall()

    @property
    def lastrowid(self):
        return self.cursor.lastrowid


def login_required(view):
    @wraps(view)
    def wrapped(*args, **kwargs):
        if not session.get("user_id"):
            if request.path.startswith("/api/"):
                return jsonify({"error": "Please sign in to continue."}), 401
            return redirect("/signin")
        return view(*args, **kwargs)
    return wrapped


@app.before_request
def validate_csrf_token():
    if request.method in ("GET", "HEAD", "OPTIONS"):
        return None

    token = session.get("csrf_token")
    supplied = request.headers.get("X-CSRF-Token", "")
    if not token or not secrets.compare_digest(token, supplied):
        return jsonify({"error": "Your session expired. Refresh and try again."}), 400
    return None


@app.route("/signin")
def sign_in_page():
    if session.get("user_id"):
        return redirect("/")
    return send_from_directory(FRONTEND, "signin.html")


@app.route("/signup")
def sign_up_page():
    if session.get("user_id"):
        return redirect("/")
    return send_from_directory(FRONTEND, "signup.html")


@app.route("/setup")
def setup_page():
    return send_from_directory(FRONTEND, "setup.html")


@app.route("/api/auth/csrf")
def csrf_token():
    if "csrf_token" not in session:
        session["csrf_token"] = secrets.token_urlsafe(32)
    return jsonify({"csrf_token": session["csrf_token"]})


@app.route("/api/auth/me")
def current_user():
    user_id = session.get("user_id")
    if not user_id:
        return jsonify({"authenticated": False})

    with db() as c:
        user = c.execute(
            "SELECT id, email FROM users WHERE id=%s", (user_id,)
        ).fetchone()
    if user is None:
        session.clear()
        return jsonify({"authenticated": False})
    return jsonify({
        "authenticated": True,
        "id": user["id"],
        "email": user["email"],
    })


@app.route("/api/auth/signup", methods=["POST"])
def sign_up():
    payload = request.get_json(silent=True)
    email = payload.get("email", "") if isinstance(payload, dict) else ""
    password = payload.get("password", "") if isinstance(payload, dict) else ""
    email = email.strip().lower() if isinstance(email, str) else ""

    if len(email) > 254 or not re.fullmatch(r"[^@\s]+@[^@\s]+\.[^@\s]+", email):
        return jsonify({"error": "Enter a valid email address."}), 400
    if not isinstance(password, str) or len(password) < 8:
        return jsonify({"error": "Use a password with at least 8 characters."}), 400

    password_hash = generate_password_hash(password)
    try:
        with db() as c:
            existing_users = c.execute(
                "SELECT COUNT(*) AS count FROM users"
            ).fetchone()["count"]
            c.execute(
                "INSERT INTO users (email, password_hash) VALUES (%s,%s)",
                (email, password_hash),
            )
            user_id = c.lastrowid
            if existing_users == 0:
                c.execute(
                    "UPDATE documents SET owner_id=%s WHERE owner_id IS NULL",
                    (user_id,),
                )
    except (sqlite3.IntegrityError, pymysql.err.IntegrityError):
        return jsonify({"error": "An account with that email already exists."}), 409

    session.clear()
    session["user_id"] = user_id
    session["csrf_token"] = secrets.token_urlsafe(32)
    session.permanent = True
    return jsonify({
        "authenticated": True,
        "csrf_token": session["csrf_token"],
    }), 201


@app.route("/api/auth/signin", methods=["POST"])
def sign_in():
    payload = request.get_json(silent=True)
    email = payload.get("email", "") if isinstance(payload, dict) else ""
    password = payload.get("password", "") if isinstance(payload, dict) else ""
    email = email.strip().lower() if isinstance(email, str) else ""

    if not isinstance(password, str) or not email:
        return jsonify({"error": "Enter your email and password."}), 400

    with db() as c:
        user = c.execute(
            "SELECT id, password_hash FROM users WHERE email=%s", (email,)
        ).fetchone()
    if user is None or not check_password_hash(user["password_hash"], password):
        return jsonify({"error": "Email or password is incorrect."}), 401

    session.clear()
    session["user_id"] = user["id"]
    session["csrf_token"] = secrets.token_urlsafe(32)
    session.permanent = True
    return jsonify({
        "authenticated": True,
        "csrf_token": session["csrf_token"],
    })


@app.route("/api/auth/signout", methods=["POST"])
@login_required
def sign_out():
    session.clear()
    return jsonify({"signed_out": True})


def init_sqlite_db():
    conn = sqlite3.connect(SQLITE_DB_PATH)
    try:
        conn.executescript(
            """
            CREATE TABLE IF NOT EXISTS users (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                email TEXT NOT NULL UNIQUE,
                password_hash TEXT NOT NULL,
                created_at TEXT DEFAULT CURRENT_TIMESTAMP
            );
            CREATE TABLE IF NOT EXISTS documents (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                name TEXT NOT NULL,
                type TEXT NOT NULL,
                stored_as TEXT NOT NULL,
                size INTEGER,
                chunks INTEGER,
                owner_id INTEGER,
                uploaded_at TEXT DEFAULT CURRENT_TIMESTAMP
            );
            CREATE TABLE IF NOT EXISTS chunks (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                doc_id INTEGER NOT NULL,
                idx INTEGER,
                text TEXT,
                embedding TEXT,
                FOREIGN KEY (doc_id) REFERENCES documents(id) ON DELETE CASCADE
            );
            """
        )
        chunk_columns = {
            row[1] for row in conn.execute("PRAGMA table_info(chunks)").fetchall()
        }
        if "embedding" not in chunk_columns:
            conn.execute("ALTER TABLE chunks ADD COLUMN embedding TEXT")
        document_columns = {
            row[1] for row in conn.execute("PRAGMA table_info(documents)").fetchall()
        }
        if "owner_id" not in document_columns:
            conn.execute("ALTER TABLE documents ADD COLUMN owner_id INTEGER")
        conn.commit()
    finally:
        conn.close()


def init_db():
    global DB_MODE
    database_name = MYSQL_DATABASE.replace("`", "``")
    try:
        conn = mysql_connection(include_database=False)
    except pymysql.Error:
        DB_MODE = "sqlite"
        init_sqlite_db()
        return
    try:
        with conn.cursor() as cursor:
            cursor.execute(
                "CREATE DATABASE IF NOT EXISTS `%s` "
                "CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci"
                % database_name
            )
        conn.commit()
    finally:
        conn.close()

    with db() as c:
        c.execute(
            """
            CREATE TABLE IF NOT EXISTS users (
                id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
                email VARCHAR(254) NOT NULL,
                password_hash VARCHAR(255) NOT NULL,
                created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
                PRIMARY KEY (id),
                UNIQUE KEY uq_users_email (email)
            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
            """
        )
        c.execute(
            """
            CREATE TABLE IF NOT EXISTS documents (
                id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
                name VARCHAR(255) NOT NULL,
                type VARCHAR(20) NOT NULL,
                stored_as VARCHAR(255) NOT NULL,
                size BIGINT UNSIGNED,
                chunks INT UNSIGNED,
                uploaded_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
                PRIMARY KEY (id)
            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
            """
        )
        c.execute("SHOW COLUMNS FROM documents LIKE 'owner_id'")
        if c.fetchone() is None:
            c.execute("ALTER TABLE documents ADD COLUMN owner_id BIGINT UNSIGNED NULL")
        c.execute(
            """
            CREATE TABLE IF NOT EXISTS chunks (
                id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
                doc_id BIGINT UNSIGNED NOT NULL,
                idx INT UNSIGNED,
                text LONGTEXT,
                PRIMARY KEY (id),
                CONSTRAINT fk_chunks_document
                    FOREIGN KEY (doc_id) REFERENCES documents(id)
                    ON DELETE CASCADE
            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
            """
        )
        c.execute("SHOW COLUMNS FROM chunks LIKE 'embedding'")
        if c.fetchone() is None:
            c.execute("ALTER TABLE chunks ADD COLUMN embedding LONGTEXT")


def migrate_sqlite():
    if DB_MODE == "sqlite" or not os.path.exists(SQLITE_DB_PATH):
        return

    sqlite_conn = sqlite3.connect(SQLITE_DB_PATH)
    sqlite_conn.row_factory = sqlite3.Row
    try:
        documents = sqlite_conn.execute(
            "SELECT id, name, type, stored_as, size, chunks, uploaded_at "
            "FROM documents ORDER BY id"
        ).fetchall()
        chunk_rows = sqlite_conn.execute(
            "SELECT id, doc_id, idx, text FROM chunks ORDER BY id"
        ).fetchall()
    finally:
        sqlite_conn.close()

    with db() as c:
        for row in documents:
            c.execute(
                "INSERT IGNORE INTO documents "
                "(id, name, type, stored_as, size, chunks, uploaded_at) "
                "VALUES (%s,%s,%s,%s,%s,%s,%s)",
                (
                    row["id"], row["name"], row["type"], row["stored_as"],
                    row["size"], row["chunks"], row["uploaded_at"],
                ),
            )
        for row in chunk_rows:
            c.execute(
                "INSERT IGNORE INTO chunks (id, doc_id, idx, text) "
                "VALUES (%s,%s,%s,%s)",
                (row["id"], row["doc_id"], row["idx"], row["text"]),
            )


def extract_text(path, ext):
    if ext == ".pdf":
        reader = PdfReader(path)
        return "\n".join((p.extract_text() or "") for p in reader.pages)
    if ext == ".docx":
        d = Document(path)
        parts = [p.text for p in d.paragraphs]
        for t in d.tables:
            for row in t.rows:
                parts.append(" | ".join(c.text for c in row.cells))
        return "\n".join(parts)
    if ext == ".xlsx":
        wb = load_workbook(path, read_only=True, data_only=True)
        lines = []
        try:
            for ws in wb.worksheets:
                lines.append("[Sheet: %s]" % ws.title)
                for row in ws.iter_rows(values_only=True):
                    cells = ["" if v is None else str(v) for v in row]
                    if any(cells):
                        lines.append(" | ".join(cells))
        finally:
            wb.close()
        return "\n".join(lines)
    if ext == ".csv":
        with open(path, newline="", encoding="utf-8", errors="ignore") as f:
            return "\n".join(" | ".join(r) for r in csv.reader(f))
    return ""


def split_text(text):
    text = re.sub(r"\s+", " ", text).strip()
    if not text:
        return []
    chunks, start = [], 0
    while True:
        chunks.append(text[start:start + CHUNK_SIZE])
        if start + CHUNK_SIZE >= len(text):
            break
        start += CHUNK_SIZE - OVERLAP
    return chunks


def embed_chunks(chunks):
    if not GOOGLE_API_KEY:
        raise RuntimeError("GOOGLE_API_KEY is not configured.")

    client = genai.Client(api_key=GOOGLE_API_KEY)
    embeddings = []
    for start in range(0, len(chunks), 100):
        response = client.models.embed_content(
            model=GOOGLE_EMBEDDING_MODEL,
            contents=chunks[start:start + 100],
            config=types.EmbedContentConfig(
                task_type="RETRIEVAL_DOCUMENT",
                output_dimensionality=EMBEDDING_DIMENSIONS,
            ),
        )
        embeddings.extend(
            json.dumps(item.values)
            for item in response.embeddings
        )
    return embeddings


def embed_query(text):
    if not GOOGLE_API_KEY:
        raise RuntimeError("GOOGLE_API_KEY is not configured.")

    client = genai.Client(api_key=GOOGLE_API_KEY)
    response = client.models.embed_content(
        model=GOOGLE_EMBEDDING_MODEL,
        contents=text,
        config=types.EmbedContentConfig(
            task_type="RETRIEVAL_QUERY",
            output_dimensionality=EMBEDDING_DIMENSIONS,
        ),
    )
    return response.embeddings[0].values


def cosine_similarity(left, right):
    if len(left) != len(right):
        return -1.0
    dot = sum(a * b for a, b in zip(left, right))
    left_norm = sum(a * a for a in left) ** 0.5
    right_norm = sum(b * b for b in right) ** 0.5
    if not left_norm or not right_norm:
        return -1.0
    return dot / (left_norm * right_norm)


def row_to_dict(r):
    return {
        "id": r["id"],
        "name": r["name"],
        "type": r["type"],
        "chunks": r["chunks"],
        "size": r["size"],
        "uploaded_at": r["uploaded_at"],
    }


# ---------- pages ----------
@app.route("/")
@login_required
def index():
    return send_from_directory(FRONTEND, "index.html")


@app.route("/document/<int:doc_id>")
@login_required
def document_details(doc_id):
    return send_from_directory(FRONTEND, "detail.html")


@app.route("/bot/<bot_id>")
@login_required
def bot_workspace(bot_id):
    return send_from_directory(FRONTEND, "bot.html")


@app.route("/style.css")
def css():
    return send_from_directory(FRONTEND, "style.css")


@app.route("/script.js")
def js():
    return send_from_directory(FRONTEND, "script.js")


@app.route("/detail.js")
def detail_js():
    return send_from_directory(FRONTEND, "detail.js")


@app.route("/bot.js")
def bot_js():
    return send_from_directory(FRONTEND, "bot.js")


@app.route("/auth-client.js")
def auth_client_js():
    return send_from_directory(FRONTEND, "auth-client.js")


@app.route("/auth.js")
def auth_js():
    return send_from_directory(FRONTEND, "auth.js")


@app.route("/ui.js")
def ui_js():
    return send_from_directory(FRONTEND, "ui.js")


# ---------- API ----------
@app.route("/api/documents")
@login_required
def list_documents():
    with db() as c:
        rows = c.execute(
            "SELECT * FROM documents WHERE owner_id=%s ORDER BY id",
            (session["user_id"],),
        ).fetchall()
    return jsonify([row_to_dict(r) for r in rows])


@app.route("/api/documents/<int:doc_id>", methods=["GET"])
@login_required
def get_document(doc_id):
    with db() as c:
        row = c.execute(
            "SELECT * FROM documents WHERE id=%s AND owner_id=%s",
            (doc_id, session["user_id"]),
        ).fetchone()
        if row is None:
            return jsonify({"error": "Document not found."}), 404
        chunk_rows = c.execute(
            "SELECT idx, text FROM chunks WHERE doc_id=%s ORDER BY idx",
            (doc_id,),
        ).fetchall()

    data = row_to_dict(row)
    data["chunk_list"] = [
        {"index": chunk["idx"], "text": chunk["text"]}
        for chunk in chunk_rows
    ]
    return jsonify(data)


@app.route("/api/documents/<int:doc_id>/file")
@login_required
def get_document_file(doc_id):
    with db() as c:
        row = c.execute(
            "SELECT name, type, stored_as FROM documents "
            "WHERE id=%s AND owner_id=%s",
            (doc_id, session["user_id"]),
        ).fetchone()
    if row is None:
        return jsonify({"error": "Document not found."}), 404
    if row["type"] != "pdf":
        return jsonify({"error": "This document is not a PDF."}), 404

    download_name = row["name"]
    extension = os.path.splitext(row["stored_as"])[1]
    if extension and not download_name.lower().endswith(extension.lower()):
        download_name += extension
    return send_from_directory(
        UPLOAD_DIR,
        row["stored_as"],
        mimetype="application/pdf",
        as_attachment=request.args.get("download") == "1",
        download_name=download_name,
    )


@app.route("/api/documents/<int:doc_id>/word")
@login_required
def get_document_word(doc_id):
    with db() as c:
        row = c.execute(
            "SELECT type, stored_as FROM documents WHERE id=%s AND owner_id=%s",
            (doc_id, session["user_id"]),
        ).fetchone()
    if row is None:
        return jsonify({"error": "Document not found."}), 404
    if row["type"] != "word":
        return jsonify({"error": "This document is not a Word file."}), 404

    try:
        import mammoth
    except ImportError:
        return jsonify({
            "error": "Word formatting is unavailable. Install the mammoth package."
        }), 503

    path = os.path.join(UPLOAD_DIR, row["stored_as"])
    try:
        # Close the file afterwards, or Windows will refuse to delete it.
        with open(path, "rb") as f:
            result = mammoth.convert_to_html(f)
    except Exception as e:
        return jsonify({"error": "Could not format the Word document: %s" % e}), 500

    return jsonify({"html": result.value})


def preview_sheet(name, rows):
    """Turn spreadsheet rows into text cells, skipping blank rows."""
    kept, truncated = [], False
    for row in rows:
        cells = ["" if v is None else str(v) for v in row]
        if not any(cells):
            continue
        if len(kept) == PREVIEW_ROWS:
            truncated = True
            break
        if any(cells[PREVIEW_COLUMNS:]):
            truncated = True
        kept.append(cells[:PREVIEW_COLUMNS])

    # Drop empty columns on the right and make every row the same length.
    width = max(
        (i + 1 for row in kept for i, cell in enumerate(row) if cell), default=0
    )
    kept = [(row + [""] * width)[:width] for row in kept]
    return {"name": name, "rows": kept, "truncated": truncated}


@app.route("/api/documents/<int:doc_id>/excel")
@login_required
def get_document_excel(doc_id):
    with db() as c:
        row = c.execute(
            "SELECT name, type, stored_as FROM documents "
            "WHERE id=%s AND owner_id=%s",
            (doc_id, session["user_id"]),
        ).fetchone()
    if row is None:
        return jsonify({"error": "Document not found."}), 404
    if row["type"] != "excel":
        return jsonify({"error": "This document is not an Excel or CSV file."}), 404

    path = os.path.join(UPLOAD_DIR, row["stored_as"])
    try:
        if path.lower().endswith(".csv"):
            with open(path, newline="", encoding="utf-8-sig", errors="ignore") as f:
                sheets = [preview_sheet(row["name"], csv.reader(f))]
        else:
            workbook = load_workbook(path, read_only=True, data_only=True)
            try:
                sheets = [
                    preview_sheet(ws.title, ws.iter_rows(values_only=True))
                    for ws in workbook.worksheets
                ]
            finally:
                workbook.close()
    except Exception as e:
        return jsonify({"error": "Could not open the spreadsheet: %s" % e}), 500

    return jsonify({"sheets": sheets})


@app.route("/api/upload", methods=["POST"])
@login_required
def upload():
    added, errors = [], []
    display_names = request.form.getlist("display_names")
    for index, f in enumerate(request.files.getlist("files")):
        original_name = f.filename or "unnamed"
        ext = os.path.splitext(original_name)[1].lower()
        if ext in (".doc", ".xls"):
            errors.append("%s: old format, please save it as .docx or .xlsx first." % original_name)
            continue
        if ext not in TYPES:
            errors.append("%s: unsupported file type." % original_name)
            continue

        name = original_name
        if index < len(display_names):
            name = display_names[index].strip()
            if not name:
                errors.append("%s: enter a display name." % original_name)
                continue
            if len(name) > 255 or "/" in name or "\\" in name or "\x00" in name:
                errors.append("%s: invalid display name." % original_name)
                continue

        stored_as = uuid.uuid4().hex + ext
        path = os.path.join(UPLOAD_DIR, stored_as)
        f.save(path)

        try:
            chunks = split_text(extract_text(path, ext))
        except Exception as e:
            os.remove(path)
            errors.append("%s: could not read the file (%s)." % (original_name, e))
            continue
        if not chunks:
            os.remove(path)
            errors.append("%s: no readable text found (scanned PDF?)." % original_name)
            continue

        try:
            embeddings = embed_chunks(chunks)
        except Exception as e:
            os.remove(path)
            errors.append("%s: could not create embeddings (%s)." % (original_name, e))
            continue

        with db() as c:
            cur = c.execute(
                "INSERT INTO documents "
                "(name, type, stored_as, size, chunks, owner_id) "
                "VALUES (%s,%s,%s,%s,%s,%s)",
                (
                    name, TYPES[ext], stored_as, os.path.getsize(path),
                    len(chunks), session["user_id"],
                ),
            )
            doc_id = cur.lastrowid
            c.executemany(
                "INSERT INTO chunks (doc_id, idx, text, embedding) "
                "VALUES (%s,%s,%s,%s)",
                [
                    (doc_id, i, text, embedding)
                    for i, (text, embedding) in enumerate(zip(chunks, embeddings))
                ],
            )
            row = c.execute(
                "SELECT * FROM documents WHERE id=%s", (doc_id,)
            ).fetchone()
        added.append(row_to_dict(row))

    return jsonify({"added": added, "errors": errors})


@app.route("/api/documents/<int:doc_id>", methods=["PATCH"])
@login_required
def rename_document(doc_id):
    payload = request.get_json(silent=True)
    name = payload.get("name") if isinstance(payload, dict) else None
    if not isinstance(name, str) or not name.strip():
        return jsonify({"error": "A document name is required."}), 400

    name = name.strip()
    if len(name) > 255 or "/" in name or "\\" in name or "\x00" in name:
        return jsonify({"error": "The document name is invalid."}), 400

    with db() as c:
        row = c.execute(
            "SELECT id FROM documents WHERE id=%s AND owner_id=%s",
            (doc_id, session["user_id"]),
        ).fetchone()
        if row is None:
            return jsonify({"error": "Document not found."}), 404
        c.execute(
            "UPDATE documents SET name=%s WHERE id=%s AND owner_id=%s",
            (name, doc_id, session["user_id"]),
        )

    return jsonify({"id": doc_id, "name": name})


@app.route("/api/documents/<int:doc_id>", methods=["DELETE"])
@login_required
def delete_document(doc_id):
    with db() as c:
        row = c.execute(
            "SELECT stored_as FROM documents WHERE id=%s AND owner_id=%s",
            (doc_id, session["user_id"]),
        ).fetchone()
        if row is None:
            return jsonify({"error": "Document not found."}), 404

        path = os.path.abspath(os.path.join(UPLOAD_DIR, row["stored_as"]))
        upload_dir = os.path.abspath(UPLOAD_DIR)
        if os.path.commonpath([upload_dir, path]) != upload_dir:
            return jsonify({"error": "Stored file path is invalid."}), 500

        c.execute("DELETE FROM chunks WHERE doc_id=%s", (doc_id,))
        c.execute("DELETE FROM documents WHERE id=%s", (doc_id,))

        if os.path.exists(path):
            try:
                os.remove(path)
            except OSError as e:
                raise OSError("Could not delete the stored file: %s" % e) from e

    return jsonify({"deleted": doc_id})


@app.route("/api/chat", methods=["POST"])
@login_required
def chat():
    payload = request.get_json(silent=True)
    question = payload.get("question") if isinstance(payload, dict) else None
    document_ids = payload.get("document_ids") if isinstance(payload, dict) else None
    all_knowledge = (
        isinstance(payload, dict) and payload.get("all_knowledge") is True
    )

    if not isinstance(question, str) or not question.strip():
        return jsonify({"error": "A question is required."}), 400
    if not all_knowledge:
        if document_ids is None:
            document_ids = []
        if not isinstance(document_ids, list):
            return jsonify({"error": "Knowledge document IDs are invalid."}), 400
        if document_ids:
            try:
                document_ids = [int(value) for value in document_ids]
            except (TypeError, ValueError):
                return jsonify({"error": "Knowledge document IDs are invalid."}), 400
            document_ids = list(dict.fromkeys(document_ids))

    rows = []
    if all_knowledge or document_ids:
        with db() as c:
            query = (
                "SELECT chunks.doc_id, chunks.idx, chunks.text, chunks.embedding "
                "FROM chunks JOIN documents ON documents.id=chunks.doc_id "
                "WHERE documents.owner_id=%s "
            )
            params = (session["user_id"],)
            if not all_knowledge:
                placeholders = ",".join(["%s"] * len(document_ids))
                query += "AND chunks.doc_id IN (" + placeholders + ") "
                params += tuple(document_ids)
            query += (
                "AND chunks.embedding IS NOT NULL AND chunks.embedding != '' "
                "ORDER BY chunks.doc_id, chunks.idx"
            )
            rows = c.execute(query, params).fetchall()

    if not rows and not all_knowledge and document_ids:
        return jsonify({
            "error": "The knowledge base has no embeddings. Upload or re-upload documents."
        }), 400

    relevant = []
    if rows:
        try:
            query_vector = embed_query(question.strip())
            scored = []
            for row in rows:
                try:
                    chunk_vector = json.loads(row["embedding"])
                    score = cosine_similarity(query_vector, chunk_vector)
                except (TypeError, ValueError, json.JSONDecodeError):
                    continue
                scored.append((score, row["text"], row["doc_id"], row["idx"]))
        except Exception as e:
            return jsonify({"error": "Could not embed the question: %s" % e}), 502

        scored.sort(key=lambda item: item[0], reverse=True)
        relevant = scored[:5]
        if not relevant:
            return jsonify({"error": "No valid embeddings were found."}), 400

    context = "\n\n".join(
        "[Document %s, chunk %s]\n%s" % (doc_id, idx, text)
        for _, text, doc_id, idx in relevant
    ) or "(No knowledge-base context is available for this question.)"
    prompt = (
        "You are a helpful AI assistant. Use relevant knowledge context when it helps "
        "answer the user's question. The user may ask about topics not covered in the "
        "knowledge base; answer those using your general knowledge instead of refusing. "
        "When an answer is based on general knowledge rather than the provided context, "
        "make that clear. Never claim general knowledge came from the user's documents. "
        "Be accurate, acknowledge uncertainty, and do not invent details.\n\n"
        "Knowledge context:\n%s\n\nQuestion:\n%s"
    ) % (context, question.strip())

    try:
        client = genai.Client(api_key=GOOGLE_API_KEY)
        response = client.models.generate_content(
            model=GOOGLE_CHAT_MODEL,
            contents=prompt,
        )
        answer = (response.text or "").strip()
    except Exception as e:
        return jsonify({"error": "Could not generate an answer: %s" % e}), 502

    if not answer:
        return jsonify({"error": "The chatbot returned an empty answer."}), 502
    return jsonify({"answer": answer})


@app.errorhandler(413)
def too_large(_):
    return jsonify({"added": [], "errors": ["Upload too large (50 MB limit)."]}), 413


if __name__ == "__main__":
    init_db()
    migrate_sqlite()
    app.run(host="0.0.0.0", port=5000, debug=True, use_reloader=False)
