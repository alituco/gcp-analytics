import { createDunnItemSalesExportProxy } from "../../../../src/features/itemSales/api/exportProxy";

export const config = { api: { bodyParser: false, responseLimit: false } };

export default createDunnItemSalesExportProxy(
  process.env.NEXT_PUBLIC_BACKEND_ORIGIN || "http://localhost:4000",
);
