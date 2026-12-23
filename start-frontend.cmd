@echo off
cd frontend
if not exist node_modules (
    echo Installing npm dependencies...
    npm install
)

echo Starting Vite React Frontend on http://localhost:5173 with HMR...
npm run dev
