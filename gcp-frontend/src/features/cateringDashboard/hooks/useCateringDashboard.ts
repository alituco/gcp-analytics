import { useState, useEffect, useCallback } from "react";
import type {
  CateringCustomer,
  CateringKPI,
  CateringTimeRange,
  CustomerType,
} from "../types";
import {
  fetchCateringCustomers,
  fetchCateringFees,
  fetchCateringFlow,
  fetchCateringKpis,
  fetchCateringValidation,
  mapBackendCustomer,
  mapBackendKpis,
  type BackendFeeRow,
  type BackendFlowTotals,
  type BackendValidationRow,
} from "../api/cateringApi";

interface UseCateringDashboardState {
  loading: boolean;
  error: string | null;
  kpis: CateringKPI[];
  customers: CateringCustomer[];
  fees: BackendFeeRow[];
  flow: BackendFlowTotals | null;
  validation: BackendValidationRow[];
}

export function useCateringDashboard(
  timeRange: CateringTimeRange,
  customerType: CustomerType,
) {
  const [state, setState] = useState<UseCateringDashboardState>({
    loading: true,
    error: null,
    kpis: [],
    customers: [],
    fees: [],
    flow: null,
    validation: [],
  });

  const load = useCallback(async () => {
    setState((s) => ({ ...s, loading: true, error: null }));
    try {
      const [backendCustomers, backendKpis, fees, flow, validation] =
        await Promise.all([
          fetchCateringCustomers(timeRange, customerType),
          fetchCateringKpis(timeRange, customerType),
          fetchCateringFees({ timeRange }),
          fetchCateringFlow(timeRange),
          fetchCateringValidation(timeRange),
        ]);

      setState({
        loading: false,
        error: null,
        customers: backendCustomers.map(mapBackendCustomer),
        kpis: mapBackendKpis(backendKpis),
        fees,
        flow,
        validation,
      });
    } catch (err) {
      setState((s) => ({
        ...s,
        loading: false,
        error:
          err instanceof Error ? err.message : "Failed to load catering data",
      }));
    }
  }, [timeRange, customerType]);

  useEffect(() => {
    void load();
  }, [load]);

  return { ...state, reload: load };
}
