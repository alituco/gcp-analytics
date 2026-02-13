import React, {
  useCallback,
  useMemo,
  useState,
  useEffect,
  useRef,
} from "react";
import GridLayout, { ResponsiveGridLayout } from "react-grid-layout";
import type { Layout } from "react-grid-layout";
import type { WidgetConfig } from "../types";
import WidgetWrapper from "./widgets/WidgetWrapper";
import KPIWidget from "./widgets/KPIWidget";
import ChartWidget from "./widgets/ChartWidget";
import TableWidget from "./widgets/TableWidget";

import "react-grid-layout/css/styles.css";
import "react-resizable/css/styles.css";

type Layouts = Record<string, Layout>;

interface DashboardCanvasProps {
  widgets: WidgetConfig[];
  onLayoutChange: (widgets: WidgetConfig[]) => void;
  onEditWidget: (widget: WidgetConfig) => void;
  onDeleteWidget: (id: string) => void;
  selectedWidgetId?: string | null;
}

const COLS = 12;
const ROW_HEIGHT = 100;

export default function DashboardCanvas({
  widgets,
  onLayoutChange,
  onEditWidget,
  onDeleteWidget,
  selectedWidgetId,
}: DashboardCanvasProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const [containerWidth, setContainerWidth] = useState(1200);

  useEffect(() => {
    const updateWidth = () => {
      if (containerRef.current) {
        setContainerWidth(containerRef.current.offsetWidth - 32); // subtract padding
      }
    };

    updateWidth();
    window.addEventListener("resize", updateWidth);
    return () => window.removeEventListener("resize", updateWidth);
  }, []);

  // Convert widgets to grid layout format
  const layout = useMemo(
    () =>
      widgets.map((w) => ({
        i: w.id,
        x: w.x,
        y: w.y,
        w: w.w,
        h: w.h,
        minW: w.minW || 2,
        minH: w.minH || 2,
      })),
    [widgets],
  );

  const layouts = useMemo<Layouts>(() => ({ lg: layout }), [layout]);

  // Handle layout changes from grid
  const handleLayoutChange = useCallback(
    (newLayout: Layout) => {
      const updatedWidgets = widgets.map((widget) => {
        const layoutItem = newLayout.find((l) => l.i === widget.id);
        if (layoutItem) {
          return {
            ...widget,
            x: layoutItem.x,
            y: layoutItem.y,
            w: layoutItem.w,
            h: layoutItem.h,
          };
        }
        return widget;
      });
      onLayoutChange(updatedWidgets);
    },
    [widgets, onLayoutChange],
  );

  // Render widget content based on type
  const renderWidgetContent = (widget: WidgetConfig) => {
    switch (widget.type) {
      case "kpi-card":
        return <KPIWidget widget={widget} />;
      case "line-chart":
      case "bar-chart":
      case "area-chart":
      case "pie-chart":
      case "donut-chart":
        return <ChartWidget widget={widget} />;
      case "data-table":
        return <TableWidget widget={widget} />;
      default:
        return (
          <div className="d-flex align-items-center justify-content-center h-100 text-muted">
            Unknown widget type
          </div>
        );
    }
  };

  if (widgets.length === 0) {
    return (
      <div
        ref={containerRef}
        className="d-flex flex-column align-items-center justify-content-center h-100 text-muted"
      >
        <i className="ri-dashboard-line fs-48 mb-3 opacity-50"></i>
        <h5 className="mb-2">No widgets yet</h5>
        <p className="fs-14 opacity-75">
          Click the <i className="ri-add-line"></i> button to add your first
          widget
        </p>
      </div>
    );
  }

  return (
    <div
      ref={containerRef}
      className="dashboard-canvas h-100"
      style={{ padding: "16px" }}
    >
      <ResponsiveGridLayout
        className="layout"
        layouts={layouts}
        cols={{ lg: COLS, md: 10, sm: 6, xs: 4, xxs: 2 }}
        rowHeight={ROW_HEIGHT}
        width={containerWidth}
        onLayoutChange={handleLayoutChange}
        margin={[16, 16]}
      >
        {widgets.map((widget) => (
          <div key={widget.id}>
            <WidgetWrapper
              widget={widget}
              onEdit={() => onEditWidget(widget)}
              onDelete={() => onDeleteWidget(widget.id)}
              isEditing={selectedWidgetId === widget.id}
            >
              {renderWidgetContent(widget)}
            </WidgetWrapper>
          </div>
        ))}
      </ResponsiveGridLayout>

      <style jsx global>{`
        .react-grid-item.react-grid-placeholder {
          background: #8b5cf6 !important;
          opacity: 0.2;
          border-radius: 8px;
        }

        .react-grid-item > .react-resizable-handle {
          background-image: none;
          width: 20px;
          height: 20px;
        }

        .react-grid-item > .react-resizable-handle::after {
          content: "";
          position: absolute;
          right: 5px;
          bottom: 5px;
          width: 8px;
          height: 8px;
          border-right: 2px solid rgba(255, 255, 255, 0.3);
          border-bottom: 2px solid rgba(255, 255, 255, 0.3);
        }

        .react-grid-item:hover > .react-resizable-handle::after {
          border-color: rgba(255, 255, 255, 0.5);
        }

        .react-grid-item.resizing {
          opacity: 0.9;
        }

        .react-grid-item.react-draggable-dragging {
          transition: none;
          z-index: 100;
          box-shadow: 0 10px 40px rgba(0, 0, 0, 0.3);
        }
      `}</style>
    </div>
  );
}
