import Link from "next/link";
import React, { createContext, useContext } from "react";
import type { UrlObject } from "url";
import { recipeCatalogTarget } from "./brandViewerState";

type DrawerNavigation = {
  priceVersion: number;
  pricesSaved: () => void;
  setReviewing: (reviewing: boolean) => void;
  openProduct: (id: string) => void;
  openIngredient: (id: string) => void;
  productHref: (id: string) => UrlObject;
};

export const CatalogDrawerContext = createContext<DrawerNavigation | null>(
  null,
);

export function useCatalogDrawers() {
  const drawers = useContext(CatalogDrawerContext);
  if (!drawers) throw new Error("Recipe catalog drawer provider is missing.");
  return drawers;
}

export function CatalogProductLink({
  productId,
  className,
  children,
}: {
  productId: string;
  className?: string;
  children: React.ReactNode;
}) {
  const drawers = useContext(CatalogDrawerContext);
  return (
    <Link
      href={
        drawers?.productHref(productId) ?? recipeCatalogTarget({ productId })
      }
      className={className}
      shallow
      scroll={false}
      onNavigate={(event) => {
        if (!drawers) return;
        event.preventDefault();
        drawers.openProduct(productId);
      }}
    >
      {children}
    </Link>
  );
}
