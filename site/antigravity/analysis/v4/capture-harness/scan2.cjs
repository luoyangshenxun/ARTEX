const fs = require("fs");
const b = fs.readFileSync(process.argv[2]).toString("latin1");
const u = new Set();
function show(lab, re, w) {
  w = w || 60; let m, n = 0;
  while ((m = re.exec(b)) && n < 10) {
    const s = b.slice(m.index, m.index + w).replace(/[^\x20-\x7e]/g, ".");
    if (!u.has(lab + s)) { u.add(lab + s); console.log(lab, JSON.stringify(s)); n++; }
  }
}
// env vars agy reads (CA, account, token, endpoint, proxy)
show("AGY_ENV", /AGY_[A-Z_]{2,30}/g, 24);
show("CA_CERT", /AGY_CA_CERT.{0,50}/g, 60);
// keyring service/account identifiers
show("KEYRING_ID", /antigravity[-_.a-z]{0,30}|agy[-_.a-z]{0,20}cred|keyring-marker[-_a-z]*/gi, 45);
// token-login flags / subcommands
show("LOGIN", /--login|--token|acp --login|sign.?in|signInWithToken|loginWithToken|--credentials/gi, 40);
// proxy env
show("PROXY_ENV", /HTTPS_PROXY|HTTP_PROXY|detect_and_use_proxy|NO_PROXY/g, 30);
