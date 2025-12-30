# audiobook-engine

FastAPI backend for the audiobook-tts MVP.

## Run manually (optional)

```bash
cd apps/engine
python -m venv .venv
. .venv/bin/activate  # (Linux/macOS)
# or: .\.venv\Scripts\Activate.ps1  (Windows PowerShell)
pip install -e .
uvicorn audiobook_engine.api.main:app --reload --port 7777
```

But normally you just run the UI dev command from `apps/desktop` and it boots the engine automatically.
