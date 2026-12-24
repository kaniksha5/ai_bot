# Knowledge Page Setup Guide

This guide explains how to run the Flask backend and HTML frontend on a new Windows computer. The frontend is served by Flask; it does not have a separate start command.

## Requirements

- Python 3.12 or newer. During installation, enable **Add Python to PATH**.
- A Google Gemini API key from [Google AI Studio](https://aistudio.google.com/apikey), required for document processing and chatbot features.
- MySQL is optional. The app falls back to a local SQLite database if it cannot connect to MySQL.

## 1. Copy the project

Copy the project folder to the new computer. Do not copy these machine-specific folders:

- `.venv/`
- `frontend/.venv/`
- `backend/__pycache__/`

To keep existing users and documents, also copy `backend/knowledge.db` and `backend/uploads/`.

## 2. Create a virtual environment and install dependencies

Open PowerShell in the project folder (the folder containing `requirements.txt`) and run:

```powershell
python -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r requirements.txt
```

Verify the dependencies:

```powershell
.\.venv\Scripts\python.exe -c "import flask, pymysql, dotenv, pypdf, docx, mammoth, openpyxl, google.genai; print('OK')"
```

It should print `OK`.

## 3. Configure `backend/.env`

If `backend/.env` does not already exist, copy the example:

```powershell
Copy-Item backend\.env.example backend\.env
```

Edit `backend/.env` and set `GOOGLE_API_KEY` to your Gemini API key. The example file also documents the optional MySQL settings and `FLASK_SECRET_KEY`. Do not overwrite an existing `.env` file that already contains your settings, and do not share or commit it.

Generate a random Flask secret key with:

```powershell
.\.venv\Scripts\python.exe -c "import secrets; print(secrets.token_hex(32))"
```

Set `SESSION_COOKIE_SECURE=false` when running over local HTTP. Set it to `true` only when serving over HTTPS.

## 4. Start the app

From the project folder:

```powershell
cd backend
..\.venv\Scripts\python.exe app.py
```

When Flask reports `Running on http://127.0.0.1:5000`, open [http://127.0.0.1:5000](http://127.0.0.1:5000). Flask serves both the backend API and frontend pages. Stop the server with **Ctrl+C** in PowerShell.

## 5. Create an account

There is no default account. Open [http://127.0.0.1:5000/signup](http://127.0.0.1:5000/signup), create an account, and then sign in.

## Troubleshooting

| Problem | Fix |
|---|---|
| `did not find executable at ...python.exe` | A virtual environment was copied from another computer. Create a fresh `.venv` by repeating step 2. |
| `'python' is not recognized` | Install Python with **Add Python to PATH**, or use `py` in place of `python`. |
| `ModuleNotFoundError` | Activate/use the project `.venv` and run the dependency-install command from step 2. |
| `GOOGLE_API_KEY is not configured` | Set `GOOGLE_API_KEY` in `backend/.env` and restart the server. |
| Logged out after every restart | Set a stable `FLASK_SECRET_KEY` in `backend/.env`. |
| `Address already in use` / port 5000 busy | Stop the other server using port 5000, then retry. |
| Other devices on the network cannot open the app | Use `http://<computer-IP>:5000` and allow port 5000 through Windows Firewall. |
| Existing users or documents are missing | Copy `backend/knowledge.db` and `backend/uploads/`, or configure the same MySQL database. |

## Quick reference

One-time setup, from the project folder:

```powershell
python -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r requirements.txt
Copy-Item backend\.env.example backend\.env  # Only if backend\.env does not already exist
```

Run every time:

```powershell
cd backend
..\.venv\Scripts\python.exe app.py
```

Open `http://127.0.0.1:5000` in your browser.
