/**
 * The GetSales API host. Every service answers under it at /{service}/v1, and the
 * webhook calls of this package go to the integrations service. This is the one place
 * the host is written: when it moves, change this line. GETSALES_API_HOST in the
 * environment overrides it for a single run.
 */
export const GETSALES_API_HOST = "https://api2.getsales.io";
