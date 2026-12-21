#!/bin/bash
set -e

echo ""
echo "  Datacore Installer"
echo "  ==================="
echo ""

MIN_NODE_MAJOR=22
MIN_NODE_MINOR=13
MIN_NODE="22.13"

# Detect OS
if [[ "$OSTYPE" == "darwin"* ]]; then
    OS="macos"
elif [[ "$OSTYPE" == "linux"* ]]; then
    OS="linux"
else
    echo "  Unsupported OS: $OSTYPE"
    echo "  Please install manually: npm install -g @datacore-one/cli"
    exit 1
fi

# Check whether installed Node.js meets >= 22.13 (returns 0 if ok, 1 otherwise)
node_meets_min() {
    if ! command -v node &> /dev/null; then
        return 1
    fi
    local ver major minor _
    ver=$(node --version | sed 's/^v//')
    IFS=. read -r major minor _ <<< "${ver%%-*}"
    [ -n "$major" ] && [ -n "$minor" ] 2>/dev/null || return 1
    if [ "$major" -gt "$MIN_NODE_MAJOR" ] 2>/dev/null; then
        return 0
    fi
    if [ "$major" -eq "$MIN_NODE_MAJOR" ] 2>/dev/null && [ "$minor" -ge "$MIN_NODE_MINOR" ] 2>/dev/null; then
        return 0
    fi
    return 1
}

# Check if npm global install needs sudo (nvm doesn't, system node does)
needs_sudo_for_npm() {
    if [ -n "${NVM_DIR:-}" ] || [[ "$(command -v node 2>/dev/null)" == *".nvm"* ]]; then
        return 1
    fi
    local prefix
    prefix=$(npm config get prefix 2>/dev/null) || return 0
    [ ! -w "$prefix/lib" ] 2>/dev/null
}

npm_global_install() {
    if needs_sudo_for_npm; then
        sudo npm install -g "$@"
    else
        npm install -g "$@"
    fi
}

if node_meets_min; then
    echo "  Node.js v$(node --version | sed 's/^v//') ... ok"
else
    if ! command -v node &> /dev/null; then
        echo "  Node.js not found. Installing..."
    else
        echo "  Node.js v$(node --version | sed 's/^v//') is too old (need v${MIN_NODE}+). Upgrading..."
    fi
    echo ""

    if [ "$OS" = "macos" ]; then
        if command -v brew &> /dev/null; then
            echo "  Installing Node.js via Homebrew..."
            brew install node 2>/dev/null || brew upgrade node 2>/dev/null || true
        else
            echo "  Installing Homebrew first..."
            /bin/bash -c "$(curl -fsSL https://raw.githubusercontent.com/Homebrew/install/HEAD/install.sh)"
            echo "  Installing Node.js via Homebrew..."
            brew install node
        fi
    elif [ "$OS" = "linux" ]; then
        echo "  Installing Node.js LTS via NodeSource..."
        curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash -
        sudo apt-get install -y nodejs
        hash -r 2>/dev/null || true
    fi

    # Verify
    if ! node_meets_min; then
        echo ""
        echo "  Node.js upgrade failed. Please install Node.js ${MIN_NODE}+ manually:"
        echo "    https://nodejs.org/"
        echo ""
        echo "  Then re-run this script."
        exit 1
    fi

    echo "  Node.js v$(node --version | sed 's/^v//') ... ok"
fi

echo ""
echo "  Installing @datacore-one/cli..."
echo ""

npm_global_install @datacore-one/cli@latest

# Verify the binary is available
hash -r 2>/dev/null || true

if ! command -v datacore &> /dev/null; then
    echo ""
    echo "  @datacore-one/cli installed but 'datacore' not found in PATH."
    NPM_BIN=$(npm config get prefix 2>/dev/null)/bin
    echo "  Add npm global bin to your PATH:"
    echo "    export PATH=\"$NPM_BIN:\$PATH\""
    echo ""
    echo "  Then run: datacore init"
    exit 0
fi

echo ""
echo "  Starting Datacore setup..."
echo ""

datacore init
