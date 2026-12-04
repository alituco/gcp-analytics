import { proxyItradeUpload } from "../../../../src/lib/api/proxyItradeUpload";

export const config = { api: { bodyParser: false } };
export default proxyItradeUpload("preview");
