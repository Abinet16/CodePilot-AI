const http = require("node:http");
const { loadConfig } = require("./config");

function createServer() {
  return http.createServer((req, res) => {
    res.setHeader("Content-Type", "application/json");
    res.end(JSON.stringify({ ok: true, path: req.url }));
  });
}

if (require.main === module) {
  const config = loadConfig(process.env);
  createServer().listen(config.port);
}

module.exports = { createServer };
