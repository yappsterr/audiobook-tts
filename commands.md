# audiobook-tts useful commands (Windows)

## 0) Restart / run the project

### Run EVERYTHING (engine + UI) via dev script
```powershell
node .\apps\desktop\scripts\dev.mjs
```

### Restart EVERYTHING
- In the terminal running it: **Ctrl + C**
- Then run again:
```powershell
node .\apps\desktop\scripts\dev.mjs
```

### Run ENGINE only (manual)
```powershell
cd .\apps\engine
.\.venv\Scripts\python.exe -m uvicorn audiobook_engine.api.main:app --reload --port 7777
```

### Run UI only (manual)
```powershell
cd .\apps\desktop
npm install
npm run ui -- --port 5174 --strictPort
```


## 1) Engine dependencies

### Install OpenAI Python SDK (needed for Ollama OpenAI-compatible API calls)
```powershell
.\apps\engine\.venv\Scripts\python.exe -m pip install openai
```

### (Optional) Reinstall engine editable
```powershell
cd .\apps\engine
.\.venv\Scripts\python.exe -m pip install -e .
```


## 2) Ollama basics

### Pull models
```powershell
ollama pull qwen2.5:14b-instruct
# optional heavier:
ollama pull gpt-oss:20b
```

### Run a model interactively
```powershell
ollama run qwen2.5:14b-instruct
```

### In interactive session: set context window
```text
/set parameter num_ctx 4096
```

### Check Ollama is alive / see models
```powershell
curl http://localhost:11434/api/tags
curl http://localhost:11434/v1/models
```


## 3) Optional: Make a ctx=4096 “alias model” (recommended)

### Create a Modelfile
```powershell
notepad .\Modelfile.qwen14b.ctx4k
```

Paste:
```text
FROM qwen2.5:14b-instruct
PARAMETER num_ctx 4096
PARAMETER temperature 0.2
```

### Build alias model
```powershell
ollama create qwen2.5:14b-instruct-ctx4k -f .\Modelfile.qwen14b.ctx4k
```


## 4) Set engine LLM env vars (PowerShell)

### Use Ollama (local)
```powershell
$env:AUDIOBOOK_LLM_PROVIDER="ollama"
$env:AUDIOBOOK_LLM_BASE_URL="http://localhost:11434/v1"
$env:AUDIOBOOK_LLM_MODEL="qwen2.5:14b-instruct"
# or if you created alias:
# $env:AUDIOBOOK_LLM_MODEL="qwen2.5:14b-instruct-ctx4k"
$env:AUDIOBOOK_LLM_MAX_TOKENS="2048"
$env:AUDIOBOOK_LLM_TEMPERATURE="0.2"
```

### (Optional) Use OpenAI remote (not your plan, but kept for completeness)
```powershell
$env:AUDIOBOOK_LLM_PROVIDER="openai"
$env:AUDIOBOOK_LLM_API_KEY="YOUR_KEY"
$env:AUDIOBOOK_LLM_MODEL="gpt-4o-mini"
```


## 5) Engine API smoke tests

### Engine health
```powershell
curl http://127.0.0.1:7777/healthz
```

### LLM config (no secrets)
```powershell
curl http://127.0.0.1:7777/llm/config
```

### Library overview (used by UI)
```powershell
curl http://127.0.0.1:7777/library/books/overview
```

### List books
```powershell
curl http://127.0.0.1:7777/library/books
```


## 6) Chapter pipeline + analysis endpoints (replace IDs)

### List chapters in a book
```powershell
curl http://127.0.0.1:7777/library/books/<BOOK_ID>/chapters
```

### Run pipeline for a chapter
```powershell
curl -X POST http://127.0.0.1:7777/library/books/<BOOK_ID>/chapters/<CHAPTER_ID>/pipeline
```

### Run LLM analysis (writes performance_plan.json)
```powershell
curl -X POST http://127.0.0.1:7777/library/books/<BOOK_ID>/chapters/<CHAPTER_ID>/analyze
```

### List artifacts for a chapter
```powershell
curl http://127.0.0.1:7777/library/books/<BOOK_ID>/chapters/<CHAPTER_ID>/artifacts
```

### Fetch an artifact
```powershell
curl http://127.0.0.1:7777/library/books/<BOOK_ID>/chapters/<CHAPTER_ID>/artifact/performance_plan.json
```

### Export chapter ZIP
```powershell
# Open in browser or use curl to download:
curl -L -o chapter.zip http://127.0.0.1:7777/library/books/<BOOK_ID>/chapters/<CHAPTER_ID>/export
```
