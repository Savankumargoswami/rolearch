// No browser request on the server's timer: there are no cookies (background jobs use the service database client).
export async function cookies() {
  return { get: () => undefined, getAll: () => [], set: () => {}, has: () => false, delete: () => {} };
}
export async function headers() {
  return new Headers();
}
