const fs = require("fs");
const b = fs.readFileSync(process.argv[2]).toString("latin1");
const SEP = "[\\/\\\\]"; // / or \
const u = new Set();
function show(lab, re, w) {
  w = w || 55;
  let m, n = 0;
  while ((m = re.exec(b)) && n < 8) {
    const s = b.slice(m.index, m.index + w).replace(/[^\x20-\x7e]/g, ".");
    if (!u.has(lab + s)) { u.add(lab + s); console.log(lab, JSON.stringify(s)); n++; }
  }
}
show("TOKENFILE", /[a-z_]*token[a-z_]*\.json|acp_token|credentials\.json|auth_state\.json/gi, 45);
show("CFGDIR", new RegExp("\\.antigravity|antigravity" + SEP + "(auth|credentials|config|token|cli)", "gi"), 55);
show("KEYRING", /keyring|wincred|DPAPI|CryptProtect|SecretService|CredRead|CredWrite/gi, 40);
show("ENVTOK", /ANTIGRAVITY_[A-Z_]+|AGY_[A-Z_]+|CLOUD_CODE_[A-Z_]+|JETSKI_[A-Z_]+/g, 42);
show("STORE", /savingTokenSource|tokenStorage|keyringAuth|refreshAndSave|StoredToken|TokenStore|FileTokenSource/g, 48);
show("PARPATH", /LOCALAPPDATA|AppData|XDG_CONFIG|HOME/g, 30);
