import json
import sqlite3
import tempfile
import unittest
from io import BytesIO
from pathlib import Path
from unittest.mock import Mock, patch

from docx import Document
from openpyxl import Workbook

from backend import app as knowledge_app


def csrf_token(client):
    response = client.get("/api/auth/csrf")
    if response.status_code != 200:
        raise AssertionError("Could not retrieve CSRF token.")
    return response.json["csrf_token"]


def signup(client, email, password="a-very-long-password"):
    return client.post(
        "/api/auth/signup",
        json={"email": email, "password": password},
        headers={"X-CSRF-Token": csrf_token(client)},
    )


class AuthenticationTests(unittest.TestCase):
    def test_bot_page_includes_shared_sidebar(self):
        with self.client.session_transaction() as session:
            session["user_id"] = 1

        response = self.client.get("/bot/ai-chat")
        self.assertEqual(response.status_code, 200)
        self.assertIn(b'<div class="app">', response.data)
        self.assertIn(b'<aside class="side">', response.data)
        self.assertIn(b'href="/bot/ai-chat"', response.data)
        response.close()

    def test_upload_uses_display_name_and_keeps_file_extension_for_download(self):
        self.assertEqual(signup(self.client, "upload@example.com").status_code, 201)
        upload_dir = Path(self.temp_dir.name) / "uploads"
        upload_dir.mkdir()
        with patch.object(knowledge_app, "UPLOAD_DIR", str(upload_dir)), \
                patch.object(knowledge_app, "extract_text", return_value="Document text"), \
                patch.object(knowledge_app, "embed_chunks", return_value=["[]"]):
            response = self.client.post(
                "/api/upload",
                data={
                    "files": (BytesIO(b"file contents"), "original-name.pdf"),
                    "display_names": "Quarterly report",
                },
                headers={"X-CSRF-Token": csrf_token(self.client)},
                content_type="multipart/form-data",
            )
            self.assertEqual(response.status_code, 200)
            self.assertEqual(response.json["added"][0]["name"], "Quarterly report")
            document_id = response.json["added"][0]["id"]
            download = self.client.get(
                "/api/documents/%s/file?download=1" % document_id
            )

        self.assertEqual(download.status_code, 200)
        self.assertIn("Quarterly report.pdf", download.headers["Content-Disposition"])
        download.close()

    def test_excel_preview_returns_rows_and_is_private(self):
        self.assertEqual(signup(self.client, "sheets@example.com").status_code, 201)
        upload_dir = Path(self.temp_dir.name) / "uploads"
        upload_dir.mkdir()
        workbook = Workbook()
        workbook.active.title = "Costs"
        workbook.active.append(["Item", "Cost", None])
        workbook.active.append([None, None, None])
        workbook.active.append(["Chairs", 1200, None])
        workbook.create_sheet("Blank")
        xlsx = BytesIO()
        workbook.save(xlsx)
        long_csv = "name,marks\n" + "A,81\n" * 600

        with patch.object(knowledge_app, "UPLOAD_DIR", str(upload_dir)), \
                patch.object(knowledge_app, "embed_chunks",
                             side_effect=lambda chunks: ["[]"] * len(chunks)):
            response = self.client.post(
                "/api/upload",
                data={"files": [
                    (BytesIO(xlsx.getvalue()), "costs.xlsx"),
                    (BytesIO(long_csv.encode("utf-8-sig")), "marks.csv"),
                ]},
                headers={"X-CSRF-Token": csrf_token(self.client)},
                content_type="multipart/form-data",
            )
            self.assertEqual(response.json["errors"], [])
            xlsx_id, csv_id = [item["id"] for item in response.json["added"]]
            xlsx_view = self.client.get("/api/documents/%s/excel" % xlsx_id)
            csv_view = self.client.get("/api/documents/%s/excel" % csv_id)

            other_client = knowledge_app.app.test_client()
            signup(other_client, "other-sheets@example.com")
            private = other_client.get("/api/documents/%s/excel" % xlsx_id)

        self.assertEqual(xlsx_view.json["sheets"], [
            {"name": "Costs", "rows": [["Item", "Cost"], ["Chairs", "1200"]],
             "truncated": False},
            {"name": "Blank", "rows": [], "truncated": False},
        ])
        sheet = csv_view.json["sheets"][0]
        self.assertEqual(sheet["rows"][0], ["name", "marks"])
        self.assertEqual(len(sheet["rows"]), knowledge_app.PREVIEW_ROWS)
        self.assertTrue(sheet["truncated"])
        self.assertEqual(private.status_code, 404)
        self.assertEqual(self.client.get("/api/documents/1/excel").status_code, 404)

    def test_documents_can_be_deleted_after_being_viewed(self):
        self.assertEqual(signup(self.client, "viewer@example.com").status_code, 201)
        upload_dir = Path(self.temp_dir.name) / "uploads"
        upload_dir.mkdir()
        word, excel = BytesIO(), BytesIO()
        document = Document()
        document.add_paragraph("Some text")
        document.save(word)
        workbook = Workbook()
        workbook.active.append(["Some", "cells"])
        workbook.save(excel)

        with patch.object(knowledge_app, "UPLOAD_DIR", str(upload_dir)), \
                patch.object(knowledge_app, "embed_chunks", return_value=["[]"]):
            added = self.client.post(
                "/api/upload",
                data={"files": [
                    (BytesIO(word.getvalue()), "a.docx"),
                    (BytesIO(excel.getvalue()), "b.xlsx"),
                ]},
                headers={"X-CSRF-Token": csrf_token(self.client)},
                content_type="multipart/form-data",
            ).json["added"]
            for item, view in zip(added, ("word", "excel")):
                url = "/api/documents/%s" % item["id"]
                self.assertEqual(self.client.get(url + "/" + view).status_code, 200)
                deleted = self.client.delete(
                    url, headers={"X-CSRF-Token": csrf_token(self.client)}
                )
                self.assertEqual(deleted.status_code, 200)
            self.assertEqual(list(upload_dir.iterdir()), [])

    def test_all_knowledge_chat_uses_only_the_current_users_documents(self):
        first_client = self.client
        self.assertEqual(signup(first_client, "chat-owner@example.com").status_code, 201)
        with first_client.session_transaction() as session:
            owner_id = session["user_id"]

        other_client = knowledge_app.app.test_client()
        self.assertEqual(signup(other_client, "other-owner@example.com").status_code, 201)
        with other_client.session_transaction() as session:
            other_owner_id = session["user_id"]

        embedding = json.dumps([1.0, 0.0])
        with knowledge_app.db() as cursor:
            cursor.execute(
                "UPDATE chunks SET embedding=%s WHERE doc_id=%s",
                (embedding, 1),
            )
            for name, text, document_owner in (
                ("owned.pdf", "Owned document content", owner_id),
                ("private.pdf", "Other owner's private content", other_owner_id),
            ):
                document = cursor.execute(
                    "INSERT INTO documents "
                    "(name, type, stored_as, size, chunks, owner_id) "
                    "VALUES (%s,%s,%s,%s,%s,%s)",
                    (name, "pdf", name, 10, 1, document_owner),
                )
                cursor.execute(
                    "INSERT INTO chunks (doc_id, idx, text, embedding) "
                    "VALUES (%s,%s,%s,%s)",
                    (document.lastrowid, 0, text, embedding),
                )

        chat_client = Mock()
        chat_client.models.generate_content.return_value.text = "Grounded answer"
        with patch.object(knowledge_app, "embed_query", return_value=[1.0, 0.0]), \
                patch.object(knowledge_app.genai, "Client", return_value=chat_client):
            response = first_client.post(
                "/api/chat",
                json={"question": "What is in my documents?", "all_knowledge": True},
                headers={"X-CSRF-Token": csrf_token(first_client)},
            )

        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json["answer"], "Grounded answer")
        prompt = chat_client.models.generate_content.call_args.kwargs["contents"]
        self.assertIn("Legacy content", prompt)
        self.assertIn("Owned document content", prompt)
        self.assertNotIn("Other owner's private content", prompt)
        self.assertIn("general knowledge", prompt)
        self.assertIn("Never claim general knowledge came from the user's documents", prompt)

    def test_chat_answers_general_questions_without_selected_knowledge(self):
        self.assertEqual(signup(self.client, "general-chat@example.com").status_code, 201)
        chat_client = Mock()
        chat_client.models.generate_content.return_value.text = "A general answer"
        with patch.object(knowledge_app, "embed_query") as embed_query, \
                patch.object(knowledge_app.genai, "Client", return_value=chat_client):
            response = self.client.post(
                "/api/chat",
                json={"question": "What causes rain?", "document_ids": []},
                headers={"X-CSRF-Token": csrf_token(self.client)},
            )

        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json["answer"], "A general answer")
        embed_query.assert_not_called()
        prompt = chat_client.models.generate_content.call_args.kwargs["contents"]
        self.assertIn("No knowledge-base context is available", prompt)
        self.assertIn("using your general knowledge", prompt)

    def test_signup_accepts_eight_character_password_and_rejects_shorter(self):
        accepted = signup(self.client, "eight@example.com", "12345678")
        self.assertEqual(accepted.status_code, 201)

        rejected = signup(self.client, "seven@example.com", "1234567")
        self.assertEqual(rejected.status_code, 400)
        self.assertEqual(
            rejected.json["error"],
            "Use a password with at least 8 characters.",
        )

    def test_mysql_cursor_execute_can_be_chained_with_fetchone(self):
        cursor = Mock()
        cursor.execute.return_value = 1
        cursor.fetchone.return_value = {"id": 1}

        result = knowledge_app.MySQLCursor(cursor).execute("SELECT id")

        self.assertEqual(result.fetchone(), {"id": 1})
        cursor.execute.assert_called_once_with("SELECT id")

    def setUp(self):
        self.temp_dir = tempfile.TemporaryDirectory()
        self.database_path = Path(self.temp_dir.name) / "knowledge.db"
        connection = sqlite3.connect(self.database_path)
        connection.executescript(
            """
            CREATE TABLE documents (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                name TEXT NOT NULL,
                type TEXT NOT NULL,
                stored_as TEXT NOT NULL,
                size INTEGER,
                chunks INTEGER,
                uploaded_at TEXT DEFAULT CURRENT_TIMESTAMP
            );
            CREATE TABLE chunks (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                doc_id INTEGER NOT NULL,
                idx INTEGER,
                text TEXT
            );
            INSERT INTO documents (name, type, stored_as, size, chunks)
            VALUES ('legacy.pdf', 'pdf', 'legacy.pdf', 10, 1);
            INSERT INTO chunks (doc_id, idx, text) VALUES (1, 0, 'Legacy content');
            """
        )
        connection.commit()
        connection.close()

        self.previous_database_path = knowledge_app.SQLITE_DB_PATH
        self.previous_db_mode = knowledge_app.DB_MODE
        self.previous_config = {
            key: knowledge_app.app.config.get(key)
            for key in ("TESTING", "SECRET_KEY")
        }
        knowledge_app.SQLITE_DB_PATH = str(self.database_path)
        knowledge_app.DB_MODE = "sqlite"
        knowledge_app.init_sqlite_db()
        knowledge_app.app.config.update(TESTING=True, SECRET_KEY="test-secret")
        self.client = knowledge_app.app.test_client()

    def tearDown(self):
        knowledge_app.SQLITE_DB_PATH = self.previous_database_path
        knowledge_app.DB_MODE = self.previous_db_mode
        knowledge_app.app.config.update(self.previous_config)
        self.temp_dir.cleanup()

    def test_signup_login_and_private_document_access(self):
        first_client = self.client
        signin_page = first_client.get("/signin")
        signup_page = first_client.get("/signup")
        self.assertEqual(signin_page.status_code, 200)
        self.assertEqual(signup_page.status_code, 200)
        signin_page.close()
        signup_page.close()
        self.assertEqual(first_client.get("/").status_code, 302)
        self.assertEqual(first_client.get("/api/documents").status_code, 401)

        first_signup = signup(first_client, "FIRST@example.com")
        self.assertEqual(first_signup.status_code, 201)
        self.assertIn("HttpOnly", first_signup.headers["Set-Cookie"])
        self.assertEqual(first_client.get("/api/documents").json[0]["name"], "legacy.pdf")
        with first_client.session_transaction() as session:
            self.assertEqual(session["user_id"], 1)

        duplicate = signup(first_client, "first@example.com")
        self.assertEqual(duplicate.status_code, 409)

        second_client = knowledge_app.app.test_client()
        self.assertEqual(signup(second_client, "second@example.com").status_code, 201)
        self.assertEqual(second_client.get("/api/documents").json, [])
        self.assertEqual(second_client.get("/api/documents/1").status_code, 404)
        self.assertEqual(
            second_client.get("/api/documents/1/file").status_code, 404
        )
        self.assertEqual(
            second_client.patch(
                "/api/documents/1",
                json={"name": "stolen.pdf"},
                headers={"X-CSRF-Token": csrf_token(second_client)},
            ).status_code,
            404,
        )
        self.assertEqual(
            second_client.delete(
                "/api/documents/1",
                headers={"X-CSRF-Token": csrf_token(second_client)},
            ).status_code,
            404,
        )

        foreign_chat = second_client.post(
            "/api/chat",
            json={"question": "What is in this file?", "document_ids": [1]},
            headers={"X-CSRF-Token": csrf_token(second_client)},
        )
        self.assertEqual(foreign_chat.status_code, 400)
        self.assertIn("no embeddings", foreign_chat.json["error"])

        signout = first_client.post(
            "/api/auth/signout",
            headers={"X-CSRF-Token": csrf_token(first_client)},
        )
        self.assertEqual(signout.status_code, 200)
        self.assertEqual(first_client.get("/").status_code, 302)
        login = first_client.post(
            "/api/auth/signin",
            json={
                "email": "first@example.com",
                "password": "a-very-long-password",
            },
            headers={"X-CSRF-Token": csrf_token(first_client)},
        )
        self.assertEqual(login.status_code, 200)
        self.assertTrue(login.json["authenticated"])
        self.assertEqual(first_client.get("/api/documents").json[0]["name"], "legacy.pdf")

    def test_login_uses_generic_errors_and_requires_csrf(self):
        self.assertEqual(signup(self.client, "person@example.com").status_code, 201)
        self.client.post(
            "/api/auth/signout",
            headers={"X-CSRF-Token": csrf_token(self.client)},
        )
        bad_login = self.client.post(
            "/api/auth/signin",
            json={"email": "person@example.com", "password": "wrong-password"},
            headers={"X-CSRF-Token": csrf_token(self.client)},
        )
        self.assertEqual(bad_login.status_code, 401)
        self.assertEqual(bad_login.json["error"], "Email or password is incorrect.")

        no_csrf = self.client.post(
            "/api/auth/signin",
            json={"email": "person@example.com", "password": "a-very-long-password"},
        )
        self.assertEqual(no_csrf.status_code, 400)


if __name__ == "__main__":
    unittest.main()
