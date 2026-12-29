# Atelier Wall — AI Smart Wall Design & Visualization Studio

Frontend and Backend are completely separated into two independent applications:

- `server/` — Standalone Node.js + Express REST API (with MySQL schema & in-memory fallback)
- `client/` — Standalone React + Vite + Tailwind CSS SPA

## 1. Run Backend (`server/`)

```bash
cd server
cp .env.example .env   # optional
npm install
npm run dev            # http://localhost:4000
```

## 2. Run Frontend (`client/`)

```bash
cd client
cp .env.example .env   # set VITE_API_BASE_URL=http://localhost:4000
npm install
npm run dev            # http://localhost:5173
```
