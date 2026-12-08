/** Wrap a PoolClient so application statements require a context-initialized transaction. */
export function wrapTransactionClient(client, initializeContext) {
  const rawQuery = client.query.bind(client);
  let transactionOpen = false;
  return new Proxy(client, {
    get(target, property, receiver) {
      if (property === "query") {
        return async (...args) => {
          const sql = typeof args[0] === "string" ? args[0].trim().toUpperCase() : "";
          if (sql === "BEGIN" || sql.startsWith("BEGIN ")) {
            if (transactionOpen) throw new Error("Nested database transactions are not supported.");
            await rawQuery(...args);
            transactionOpen = true;
            try {
              await initializeContext(client);
            } catch (error) {
              try {
                await rawQuery("ROLLBACK");
                transactionOpen = false;
              } catch {
                transactionOpen = true;
              }
              throw error;
            }
            return { rows: [], rowCount: null };
          }
          if (!transactionOpen) throw new Error("A database transaction is required for application queries.");
          const result = await rawQuery(...args);
          if (sql === "COMMIT" || sql === "ROLLBACK") transactionOpen = false;
          return result;
        };
      }
      if (property === "release") {
        return (destroy) => target.release(Boolean(destroy) || transactionOpen);
      }
      const value = Reflect.get(target, property, receiver);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}
