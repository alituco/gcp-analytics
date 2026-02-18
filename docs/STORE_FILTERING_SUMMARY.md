# Store Filtering Implementation Summary

## ✅ What Was Implemented

### Backend (Complete)

#### 1. **Store Repository** - `src/repositories/stores.repo.ts`
Created three key functions:
- `getUserAccessibleStores(franchiseeId, brandKey)` - Get all stores for a brand
- `getUserAccessibleRestaurants(franchiseeId, brandKey)` - Get unique restaurants with counts
- `getStoresByRestaurant(franchiseeId, brandKey, restaurantId)` - Get stores for specific restaurant

All queries:
- ✅ Filter by franchisee ownership + granted access
- ✅ Respect brand selection
- ✅ Check store active status
- ✅ Handle access expiration dates

#### 2. **Store Controller** - `src/controllers/stores.controller.ts`
Two API endpoints:
- `GET /api/stores/restaurants?brand=<brandKey>` → Returns restaurants list
- `GET /api/stores?brand=<brandKey>&restaurant=<restaurantId>` → Returns stores list

Both endpoints:
- ✅ Require authentication
- ✅ Validate franchisee_id exists
- ✅ Filter by selected brand

#### 3. **Routes** - `src/routes/stores.routes.ts`
- ✅ Created routes file with requireAuth middleware
- ✅ Registered in main router as `/api/stores/*`

---

### Frontend (Complete)

#### 1. **API Client** - `src/lib/api/stores.ts`
Helper functions with TypeScript types:
- `fetchRestaurants(brandKey)` → `Restaurant[]`
- `fetchStores(brandKey, restaurantId?)` → `Store[]`

#### 2. **Dashboard Updates** - `src/features/dailySales/components/DailySalesDashboard.tsx`

**New State Management:**
```typescript
const [restaurants, setRestaurants] = useState<Restaurant[]>([]);
const [selectedRestaurant, setSelectedRestaurant] = useState<string>("");
const [stores, setStores] = useState<Store[]>([]);
const [selectedStores, setSelectedStores] = useState<string[]>([]);
```

**Smart Loading Logic:**
- ✅ Load restaurants on mount using selected brand
- ✅ Auto-select if only 1 restaurant
- ✅ Load stores when restaurant selected
- ✅ Clear stores when restaurant changes

**UI Components Added:**
- ✅ Restaurant dropdown (conditional - only if >1 restaurant)
- ✅ Store dropdown (shows when restaurant selected/auto-selected)
- ✅ Loading states for better UX
- ✅ "All Stores" option in dropdown

---

## 🎨 User Experience Flow

```
┌─────────────────────────────────────────────────────────┐
│ 1. User logs in → selects brand (e.g., Rusty Taco)     │
└──────────────────┬──────────────────────────────────────┘
                   │
                   ▼
┌─────────────────────────────────────────────────────────┐
│ 2. Dashboard loads → fetches accessible restaurants     │
└──────────────────┬──────────────────────────────────────┘
                   │
                   ├─► CASE A: Single Restaurant
                   │   └─► Auto-select restaurant
                   │       └─► Load stores immediately
                   │           └─► Show only store dropdown
                   │
                   └─► CASE B: Multiple Restaurants
                       └─► Show restaurant dropdown
                           └─► User selects restaurant
                               └─► Load stores for that restaurant
                                   └─► Show store dropdown
                                       └─► User selects store (optional)
                                           └─► Dashboard filters data
```

---

## 📋 Files Created

### Backend
1. ✅ `gcp-backend/src/repositories/stores.repo.ts` (new)
2. ✅ `gcp-backend/src/controllers/stores.controller.ts` (new)
3. ✅ `gcp-backend/src/routes/stores.routes.ts` (new)

### Frontend
4. ✅ `gcp-frontend/src/lib/api/stores.ts` (new)

### Documentation
5. ✅ `docs/STORE_FILTERING.md` (new)

---

## 📝 Files Modified

### Backend
1. ✅ `gcp-backend/src/routes/index.ts` - Registered stores routes

### Frontend
2. ✅ `gcp-frontend/src/features/dailySales/components/DailySalesDashboard.tsx` - Added filtering UI

---

## 🔧 Technical Details

### Access Control Logic
```sql
-- User's accessible stores = Owned stores UNION Granted stores
SELECT * FROM stores 
WHERE owner_franchisee_id = user.franchisee_id 
  AND brand_key = selectedBrand
  
UNION

SELECT * FROM stores s
JOIN franchisee_store_access fsa ON s.id = fsa.store_id
WHERE fsa.franchisee_id = user.franchisee_id
  AND s.brand_key = selectedBrand
  AND (fsa.expires_at IS NULL OR fsa.expires_at > NOW())
```

### UI Layout
```
┌──────────────────────────────────────────────────────────────┐
│  Main Dashboard                                              │
│  Monday, February 17, 2026                                   │
│                                                              │
│  [System-Wide ▼] [Select Restaurant ▼] [All Stores ▼]      │
└──────────────────────────────────────────────────────────────┘
     View Filter    Restaurant Filter    Store Filter
     (existing)        (new)              (new)
```

---

## 🎯 Key Features

### Smart Auto-Selection
- ✅ Single restaurant? → Auto-selected, no dropdown shown
- ✅ Multiple restaurants? → Dropdown appears for selection

### Proper State Management
- ✅ Restaurant change clears selected stores
- ✅ Loading states prevent premature interaction
- ✅ Brand from localStorage drives all API calls

### Access Security
- ✅ All endpoints require authentication
- ✅ Scoped by user's franchisee_id
- ✅ Respects store ownership + granted access
- ✅ Checks expiration dates on granted access

---

## 🚀 Next Steps (Future Enhancements)

### Phase 2 - Data Integration
- [ ] Pass selected store IDs to backend API calls
- [ ] Filter KPI metrics by selected stores
- [ ] Filter chart data by selected stores
- [ ] Update leaderboards to respect store filter

### Phase 3 - Advanced Filtering
- [ ] Multi-select stores (checkbox dropdown)
- [ ] "Select All" / "Clear All" buttons
- [ ] Store search/filter in dropdown
- [ ] Save filter preferences to localStorage

### Phase 4 - User Experience
- [ ] Store groups (create custom groupings)
- [ ] Favorite stores (quick access)
- [ ] Recent selections (history)
- [ ] Regional/market level filtering

---

## 🧪 Testing Checklist

### Backend Testing
- [ ] Test with user who has 1 restaurant
- [ ] Test with user who has multiple restaurants
- [ ] Test with user who has no stores (edge case)
- [ ] Test brand filtering (different brands return different stores)
- [ ] Test expired access grants don't appear
- [ ] Test inactive stores don't appear

### Frontend Testing
- [ ] Single restaurant: Auto-selection works
- [ ] Multiple restaurants: Dropdown appears
- [ ] Restaurant change: Stores reload correctly
- [ ] Store selection: Updates state correctly
- [ ] Loading states: Prevent interaction appropriately
- [ ] Brand switching: Filters reset correctly

### Integration Testing
- [ ] Login → Brand select → Dashboard → See restaurants
- [ ] Select restaurant → See stores
- [ ] Select store → Dashboard updates (when data integration complete)
- [ ] Logout → Login as different user → See different stores

---

## 📊 Database Schema Used

```sql
-- Core tables
users (id, email, franchisee_id, ...)
stores (id, store_id, restaurant_id, brand_key, owner_franchisee_id, ...)
franchisee_store_access (franchisee_id, store_id, expires_at)

-- Relationships
users.franchisee_id → franchisees.id
stores.owner_franchisee_id → franchisees.id
franchisee_store_access.store_id → stores.id
```

---

## 🎓 Usage Example

### API Calls
```bash
# Get restaurants for a brand
GET /api/stores/restaurants?brand=rusty_taco
→ [{ restaurant_id: "RT001", name: "Restaurant 1", store_count: 5 }, ...]

# Get all stores for a brand
GET /api/stores?brand=rusty_taco
→ [{ id: 1, store_id: "12345", restaurant_id: "RT001", name: "Store A", ... }, ...]

# Get stores for specific restaurant
GET /api/stores?brand=rusty_taco&restaurant=RT001
→ [{ id: 1, store_id: "12345", restaurant_id: "RT001", name: "Store A", ... }, ...]
```

### Frontend Usage
```typescript
// In component
const selectedBrand = getSelectedBrand();
const restaurants = await fetchRestaurants(selectedBrand);
const stores = await fetchStores(selectedBrand, selectedRestaurant);
```

---

## ✨ Summary

This implementation provides a complete store filtering system that:
1. **Respects access control** - Only shows stores user can access
2. **Adapts to context** - Auto-selects when only 1 restaurant
3. **Provides flexibility** - Allows filtering by restaurant and store
4. **Maintains consistency** - Filters based on selected brand
5. **Ensures security** - All backend calls are authenticated and scoped

The foundation is now in place for filtering actual dashboard data by the selected stores!
