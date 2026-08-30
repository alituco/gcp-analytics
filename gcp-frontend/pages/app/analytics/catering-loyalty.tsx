import PlaceholderDashboard from "@/src/components/PlaceholderDashboard";
import { useRequireAnalyticsModule } from "@/src/lib/auth/useRequireAnalyticsModule";
import type { PlannedSection } from "@/src/components/PlaceholderDashboard";

const sections: PlannedSection[] = [
  {
    title: "Customer Profiles",
    description:
      "Full customer cards showing order history, LTV, average order value, preferred items, and contact info pulled from EzCater + OLO.",
    icon: "ri-user-3-line",
    status: "in_progress",
  },
  {
    title: "Loyalty Tiers",
    description:
      "Segment customers into First-Time, Occasional, Repeat, VIP, and Dormant tiers based on order frequency and LTV thresholds.",
    icon: "ri-award-line",
    status: "in_progress",
  },
  {
    title: "Churn Risk Panel",
    description:
      "Customers flagged as at-risk based on days since last order vs. their historical order cadence. Includes churn score and suggested re-engagement.",
    icon: "ri-alarm-warning-line",
    status: "in_progress",
  },
  {
    title: "Retention Cohorts",
    description:
      "Month-over-month cohort retention heatmap. Shows what % of customers from each acquisition month are still ordering N months later.",
    icon: "ri-grid-line",
    status: "planned",
  },
  {
    title: "Customer Map",
    description:
      "Geographic distribution of catering customers plotted on a map. Identify delivery coverage gaps and high-density corporate zones.",
    icon: "ri-map-pin-2-line",
    status: "blocked",
    blocker:
      "Needs geocoded delivery addresses — OLO data only has store names as vendor field.",
  },
  {
    title: "Re-engagement Campaigns",
    description:
      "Export lists of dormant or at-risk customers with last-order date, LTV, and suggested offer. Integrates with email tooling.",
    icon: "ri-mail-send-line",
    status: "planned",
  },
  {
    title: "Referral & Source Tracking",
    description:
      "Track whether customers came via EzCater marketplace vs. direct OLO link. Attribution by channel and time period.",
    icon: "ri-links-line",
    status: "planned",
  },
  {
    title: "Order Frequency Distribution",
    description:
      "Histogram of how often customers order — daily, weekly, monthly, quarterly. Spot the difference between true regulars and one-timers.",
    icon: "ri-bar-chart-2-line",
    status: "planned",
  },
];

const CateringLoyaltyPage = () => {
  const { checking } = useRequireAnalyticsModule("catering-loyalty", {
    brandOverride: "rusty_taco",
  });
  if (checking) return null;

  return (
    <PlaceholderDashboard
      title="Catering Loyalty & Customer Database"
      subtitle="Track catering customers, LTV, churn risk, and retention across EzCater + OLO"
      icon="ri-hearts-line"
      plannedSections={sections}
    />
  );
};

CateringLoyaltyPage.layout = "ContentLayout";
export default CateringLoyaltyPage;
