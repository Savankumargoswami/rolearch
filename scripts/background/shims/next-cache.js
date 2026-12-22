// Next.js page-cache helpers do nothing outside Next.js: every read goes to the database.
export const cacheLife = () => {};
export const cacheTag = () => {};
export const revalidateTag = () => {};
export const revalidatePath = () => {};
export const updateTag = () => {};
export const unstable_cache = (fn) => fn;
export const unstable_noStore = () => {};
