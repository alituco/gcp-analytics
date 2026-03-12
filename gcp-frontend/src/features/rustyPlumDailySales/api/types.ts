export type RustyPlumDailySalesStoreRow = {
  ssPK: string | number;
  store_id: string;
  org?: string;
  busiDate?: string;
  status_code?: string | number;
  host_used?: string;
  action_used?: string;
  url_used?: string;
  net_sales?: string | number | null;
  gross_sales?: string | number | null;
  net_sales_source_field?: string;
};

export interface RustyPlumDailySalesReportResponse {
  busiDate: string;
  stores: RustyPlumDailySalesStoreRow[];
  generatedAt: string;
  reportType?: string;
  cookies?: Record<string, string>;
  headers?: Record<string, string>;
  rawCookiesText?: string;
}
