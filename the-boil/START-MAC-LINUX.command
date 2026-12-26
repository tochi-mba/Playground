#!/usr/bin/env bash
cd "$(dirname "$0")" || exit 1

if ! command -v node >/dev/null 2>&1; then
  echo ""
  echo "Node.js is not installed on this computer yet!"
  echo "Download the LTS version from https://nodejs.org/ and run this file again."
  echo ""
  read -r -p "Press Enter to close..."
  exit 1
fi

if [ ! -d "node_modules" ]; then
  echo "Installing dependencies (first time only)..."
  npm install || {
    echo ""
    echo "npm install failed. Check your internet connection and try again."
    read -r -p "Press Enter to close..."
    exit 1
  }
fi

if [ ! -d "dist" ]; then
  echo "Building game client (first time only)..."
  npm run build || {
    echo ""
    echo "npm run build failed."
    read -r -p "Press Enter to close..."
    exit 1
  }
fi

echo ""
echo "Starting THE BOIL LAN server..."
npm start
