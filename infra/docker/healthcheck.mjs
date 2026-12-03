// Container health check without curl or wget in the image.
//
//   node healthcheck.mjs <PORT_ENV_VAR> <default port> <path> [--any-status]
//
// Requests http://127.0.0.1:<port><path> and exits 0 on a 2xx answer (or, with
// --any-status, on any answer below 500), 1 otherwise. The port is read from the
// same variable the server listens on, so changing it does not break the check.
/* global process, fetch, AbortSignal */

const [portVar, defaultPort, path, flag] = process.argv.slice(2);
if (!portVar || !defaultPort || !path?.startsWith("/")) {
  process.stderr.write("usage: healthcheck.mjs <PORT_ENV_VAR> <default port> <path> [--any-status]\n");
  process.exit(2);
}

const port = Number(process.env[portVar] || defaultPort);
if (!Number.isInteger(port) || port < 1 || port > 65535) {
  process.stderr.write(`invalid port in ${portVar}\n`);
  process.exit(2);
}

try {
  const res = await fetch(`http://127.0.0.1:${port}${path}`, { redirect: "manual", signal: AbortSignal.timeout(4000) });
  const healthy = flag === "--any-status" ? res.status < 500 : res.ok;
  process.exit(healthy ? 0 : 1);
} catch {
  process.exit(1);
}
