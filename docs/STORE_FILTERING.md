# Store Filtering Feature

## Overview
This feature adds restaurant and store filtering to the daily sales dashboard. Users can filter data by their accessible restaurants and stores based on their franchisee permissions and selected brand.

## Backend Implementation

### 1. Store Repository (`src/repositories/stores.repo.ts`)
New repository with three main functions:

- **`getUserAccessibleStores(franchiseeId, brandKey)`**: Returns all stores accessible to a franchisee for a specific brand (owned + granted via `franchisee_store_access`)
- **`getUserAccessibleRestaurants(franchiseeId, brandKey)`**: Returns unique restaurants (restaurant_ids) with store counts
- **`getStoresByRestaurant(franchiseeId, brandKey, restaurantId)`**: Returns stores filtered by a specific restaurant

All queries respect:
- Franchisee ownership (`stores.owner_franchisee_id`)
- Granted access (`franchisee_store_access` with expiration checks)
- Active stores only (`is_active = true`)
- Brand filtering (`brand_key`)

### 2. Store Controller (`src/controllers/stores.controller.ts`)
Two endpoints:

- **`GET /api/stores/restaurants?brand=<brandKey>`**: Returns accessible restaurants
- **`GET /api/stores?brand=<brandKey>&restaurant=<restaurantId>`**: Returns stores (optionally filtered by restaurant)

Both endpoints:
- Require authentication via `requireAuth` middleware
- Validate user has a `franchisee_id`
- Return 403 if user has no franchisee access

### 3. Routes (`src/routes/stores.routes.ts`)
Registered as `/api/stores/*` in the main router.

## Frontend Implementation

### 1. API Client (`src/lib/api/stores.ts`)
Helper functions for fetching data:

- **`fetchRestaurants(brandKey)`**: Fetch accessible restaurants
- **`fetchStores(brandKey, restaurantId?)`**: Fetch stores (optionally by restaurant)

TypeScript types:
```typescript
type Restaurant = {
  restaurant_id: string;
  name: string;
  store_count: number;
}

type Store = {
  id: number;
  store_id: string;
  restaurant_id: string;
  brand_key: string;
  name: string;
  is_active: boolean;
}
```

### 2. Daily Sales Dashboard Updates (`src/features/dailySales/components/DailySalesDashboard.tsx`)

**New State:**
- `restaurants`: List of accessible restaurants
- `selectedRestaurant`: Currently selected restaurant ID
- `stores`: List of stores for selected restaurant
- `selectedStores`: Array of selected store IDs (currently single-select)
- Loading states for both restaurants and stores

**Behavior:**
1. **On mount**: Fetch restaurants for selected brand
2. **Single restaurant**: Auto-select and load stores immediately
3. **Multiple restaurants**: Show restaurant dropdown, load stores when restaurant selected
4. **Store selection**: Filter dashboard data by selected store(s)

**UI Components:**
- **View Filter** (existing): System-Wide, Corporate-Only, Franchise-Only, Comp-Only
- **Restaurant Dropdown** (new): Only shown if >1 restaurant available
- **Store Dropdown** (new): Shown when restaurant is selected (or auto-selected)

### 3. Filter Logic
```
┌─────────────────────────────────────────┐
│ User logs in → selects brand            │
└────────────┬────────────────────────────┘
             │
             ▼
┌─────────────────────────────────────────┐
│ Dashboard fetches restaurants for brand │
└────────────┬────────────────────────────┘
             │
             ├──► 1 restaurant? → Auto-select → Load stores
             │
             └──► >1 restaurant? → Show dropdown
                                     │
                                     ▼
                          User selects restaurant
                                     │
                                     ▼
                              Load stores for restaurant
                                     │
                                     ▼
                          User selects store (optional)
                                     │
                                     ▼
                          Dashboard filters by store
```

## Database Schema Requirements

### Tables Used
- **`stores`**: Main store table with `owner_franchisee_id`, `brand_key`, `restaurant_id`, `store_id`
- **`franchisee_store_access`**: Grants additional store access with optional expiration
- **`users`**: Contains `franchisee_id` foreign key

### Key Fields
```sql
stores:
  - id (PK)
  - store_id (business ID, e.g., "12345")
  - restaurant_id (e.g., "RT001")
  - brand_key (e.g., "rusty_taco", "dunn_brothers")
  - name
  - owner_franchisee_id (FK to franchisees)
  - is_active

franchisee_store_access:
  - franchisee_id (FK)
  - store_id (FK to stores)
  - expires_at (nullable)

users:
  - id (PK)
  - franchisee_id (FK, nullable)
```

## Future Enhancements

1. **Multi-select stores**: Allow selecting multiple stores at once
2. **Store groups**: Create and save store groupings for quick access
3. **Regional filtering**: Add region/market filtering above restaurant level
4. **Store search**: Add search/filter for stores by name or ID
5. **Store favorites**: Let users mark frequently accessed stores
6. **Data filtering**: Actually filter API calls to backend based on selected store(s)

## Testing

### Backend Endpoints
```bash
# Get restaurants
curl -H "Cookie: gcp_auth=<token>" \
  "http://localhost:8000/api/stores/restaurants?brand=rusty_taco"

# Get all stores for a brand
curl -H "Cookie: gcp_auth=<token>" \
  "http://localhost:8000/api/stores?brand=rusty_taco"

# Get stores for a specific restaurant
curl -H "Cookie: gcp_auth=<token>" \
  "http://localhost:8000/api/stores?brand=rusty_taco&restaurant=RT001"
```

### Frontend Testing
1. Log in and select a brand
2. Navigate to daily sales dashboard
3. Verify restaurant dropdown appears (if >1 restaurant)
4. Select a restaurant
5. Verify store dropdown populates
6. Select a store
7. Verify dashboard shows filter is active

## Notes

- All access is scoped by `franchisee_id` (no admin bypass for store filtering)
- Selected brand is retrieved from `localStorage.selectedBrand`
- Store filtering UI is positioned next to existing view filter dropdown
- Loading states prevent interaction while data is fetching
- Auto-selection for single restaurant provides better UX
