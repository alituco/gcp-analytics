import PlaceholderDashboard from "@/src/components/PlaceholderDashboard";
import { useRequireAnalyticsModule } from "@/src/lib/auth/useRequireAnalyticsModule";
import type { PlannedSection } from "@/src/components/PlaceholderDashboard";

const sections: PlannedSection[] = [
  {
    title: "Anomaly Detection",
    description:
      "Automatically flag stores with unusual sales, voids, discounts, or labor patterns day-over-day. Surface outliers before the weekly review.",
    icon: "ri-alert-line",
    status: "planned",
  },
  {
    title: "Sales Forecast",
    description:
      "ML-based next-7-day sales forecast per store using historical patterns, day-of-week, and weather inputs. Compare actuals vs. forecast in real time.",
    icon: "ri-ai-generate",
    status: "planned",
  },
  {
    title: "AI Weekly Summary",
    description:
      "Auto-generated natural language summary of the week's performance — what went well, what didn't, and which stores need attention. Delivered via email.",
    icon: "ri-sparkling-2-line",
    status: "planned",
  },
  {
    title: "Recommended Actions",
    description:
      "Decision-support cards surfacing specific actions: re-engage a dormant catering customer, investigate a high void rate, schedule a store visit.",
    icon: "ri-todo-line",
    status: "planned",
  },
  {
    title: "Performance Benchmarking",
    description:
      "Compare each store's KPIs against brand averages, peer cohorts, and their own historical trajectory. Identify which gaps are structural vs. fixable.",
    icon: "ri-bar-chart-grouped-line",
    status: "planned",
  },
  {
    title: "Menu Intelligence",
    description:
      "Item-level sales mix analysis — which items are driving revenue vs. dragging ticket averages. Highlight mix-shift opportunities.",
    icon: "ri-restaurant-2-line",
    status: "planned",
  },
];

const IntelligencePage = () => {
  const { checking } = useRequireAnalyticsModule("intelligence", {
    brandOverride: "rusty_taco",
  });
  if (checking) return null;

  return (
    <PlaceholderDashboard
      title="Intelligence & Decision Making"
      subtitle="AI-powered insights, anomaly detection, and recommended actions"
      icon="ri-brain-line"
      plannedSections={sections}
    />
  );
};

IntelligencePage.layout = "ContentLayout";
export default IntelligencePage;
