import { AsyncLocalStorage } from "node:async_hooks";
import type { PoolClient } from "pg";
import { db as pool } from "./db";

// Only the offline coordinator binds a client. Direct web and native requests
// continue to use the normal managed pool, including its RLS initialization.
// Session checks and rate limits always use their own pool transactions.
const active = new AsyncLocalStorage<PoolClient>();
export function inOfflineTransaction() { return !!active.getStore(); }
export function withOfflineTransaction<T>(client: PoolClient, action: () => Promise<T>) {
  return active.run(borrowed(client),action);
}

function borrowed(client: PoolClient): PoolClient {
  // Finance and trips normally run independent reads via Promise.all. A
  // single transaction has only one connection, so schedule them in order.
  let tail=Promise.resolve();
  return new Proxy(client, {
    get(target,key) {
      if (key === "release") return () => {}; // The outer transaction owns the lease.
      if (key === "query") return (sql:string, values?:unknown[]) => {
        const command=sql==="BEGIN"?"SAVEPOINT offline_domain":
          sql==="COMMIT"?"RELEASE SAVEPOINT offline_domain":
          sql==="ROLLBACK"?"ROLLBACK TO SAVEPOINT offline_domain":sql;
        const result=tail.then(()=>target.query(command,values));
        tail=result.then(()=>{},()=>{});
        return result;
      };
      return Reflect.get(target,key);
    }
  });
}

export const db = new Proxy(pool,{
  get(target,key) {
    const client = active.getStore();
    if (client && key === "connect") return async () => client;
    if (client && key === "query") return client.query.bind(client);
    return Reflect.get(target,key);
  }
});
