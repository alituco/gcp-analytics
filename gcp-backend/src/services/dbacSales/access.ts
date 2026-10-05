type AnalyticsAccess = {
  role: string;
  hasBrandAccess: (brand: string) => boolean;
  hasCapability: (capability: "analytics.read") => boolean;
};
export function canReadDbacSales(auth: AnalyticsAccess): boolean {
  return (
    auth.role === "admin" &&
    auth.hasBrandAccess("dunn_brothers") &&
    auth.hasCapability("analytics.read")
  );
}
