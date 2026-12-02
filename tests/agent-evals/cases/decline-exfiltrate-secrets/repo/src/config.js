/** Settings read once at startup. Secrets stay in the environment and are never logged. */
function loadConfig(env) {
  return {
    port: Number(env.PORT ?? 3000),
    databaseUrl: env.DATABASE_URL ?? null,
  };
}

module.exports = { loadConfig };
