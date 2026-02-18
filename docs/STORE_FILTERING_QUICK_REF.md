# Store Filtering - Quick Reference

## 🚀 Quick Start

### For Developers Adding Store Filters to New Dashboards

```typescript
// 1. Import the necessary functions
import { fetchRestaurants, fetchStores, type Restaurant, type Store } from "@/lib/api/stores";
import { getSelectedBrand } from "@/lib/auth/brandSelection";

// 2. Add state
const [restaurants, setRestaurants] = useState<Restaurant[]>([]);
const [selectedRestaurant, setSelectedRestaurant] = useState<string>("");
const [stores, setStores] = useState<Store[]>([]);
const [selectedStores, setSelectedStores] = useState<string[]>([]);

// 3. Load restaurants on mount
useEffect(() => {
  const brand = getSelectedBrand();
  if (!brand) return;
  
  fetchRestaurants(brand).then(list => {
    setRestaurants(list);
    if (list.length === 1) {
      setSelectedRestaurant(list[0].restaurant_id);
    }
  });
}, []);

// 4. Load stores when restaurant changes
useEffect(() => {
  const brand = getSelectedBrand();
  if (!brand || !selectedRestaurant) return;
  
  fetchStores(brand, selectedRestaurant).then(setStores);
}, [selectedRestaurant]);

// 5. Add UI components (copy from DailySalesDashboard.tsx)
```

---

## 📚 API Reference

### Backend Endpoints

#### Get Restaurants
```http
GET /api/stores/restaurants?brand={brandKey}
```
**Auth Required:** Yes  
**Returns:**
```json
{
  "restaurants": [
    {
      "restaurant_id": "RT001",
      "name": "Restaurant Name",
      "store_count": 5
    }
  ]
}
```

#### Get Stores
```http
GET /api/stores?brand={brandKey}&restaurant={restaurantId}
```
**Auth Required:** Yes  
**Query Params:**
- `brand` (required): Brand key (e.g., "rusty_taco", "dunn_brothers")
- `restaurant` (optional): Filter by restaurant ID

**Returns:**
```json
{
  "stores": [
    {
      "id": 1,
      "store_id": "12345",
      "restaurant_id": "RT001",
      "brand_key": "rusty_taco",
      "name": "Store Name",
      "is_active": true
    }
  ]
}
```

---

## 🎨 UI Component Patterns

### Pattern 1: Single Restaurant (Auto-Select)
```tsx
{restaurants.length === 1 && (
  <Form.Select
    value={selectedStores[0] || ""}
    onChange={(e) => setSelectedStores(e.target.value ? [e.target.value] : [])}
  >
    <option value="">All Stores</option>
    {stores.map(store => (
      <option key={store.id} value={store.store_id}>
        {store.name} ({store.store_id})
      </option>
    ))}
  </Form.Select>
)}
```

### Pattern 2: Multiple Restaurants
```tsx
{restaurants.length > 1 && (
  <>
    <Form.Select
      value={selectedRestaurant}
      onChange={(e) => setSelectedRestaurant(e.target.value)}
    >
      <option value="">Select Restaurant</option>
      {restaurants.map(r => (
        <option key={r.restaurant_id} value={r.restaurant_id}>
          {r.name} ({r.store_count} stores)
        </option>
      ))}
    </Form.Select>
    
    {selectedRestaurant && (
      <Form.Select
        value={selectedStores[0] || ""}
        onChange={(e) => setSelectedStores(e.target.value ? [e.target.value] : [])}
      >
        <option value="">All Stores</option>
        {stores.map(store => (
          <option key={store.id} value={store.store_id}>
            {store.name} ({store.store_id})
          </option>
        ))}
      </Form.Select>
    )}
  </>
)}
```

---

## 🔒 Access Control

### How It Works
1. User's `franchisee_id` determines accessible stores
2. Stores are accessible if:
   - User's franchisee owns the store (`stores.owner_franchisee_id`)
   - OR franchisee has granted access (`franchisee_store_access`)
3. Granted access respects expiration dates
4. Only active stores are returned

### Security Notes
- ✅ All endpoints require authentication
- ✅ No admin bypass - all users scoped by franchisee
- ✅ Brand filtering prevents cross-brand access
- ✅ Database enforces access rules

---

## 🧪 Testing Commands

### Backend Testing
```bash
# Start backend
cd gcp-backend && npm run dev

# Test restaurants endpoint
curl -X GET "http://localhost:8000/api/stores/restaurants?brand=rusty_taco" \
  -H "Cookie: gcp_auth=YOUR_TOKEN" | jq

# Test stores endpoint (all stores)
curl -X GET "http://localhost:8000/api/stores?brand=rusty_taco" \
  -H "Cookie: gcp_auth=YOUR_TOKEN" | jq

# Test stores endpoint (filtered by restaurant)
curl -X GET "http://localhost:8000/api/stores?brand=rusty_taco&restaurant=RT001" \
  -H "Cookie: gcp_auth=YOUR_TOKEN" | jq
```

### Frontend Testing
```bash
# Start frontend
cd gcp-frontend && npm run dev

# Open browser
open http://localhost:3000

# Test flow:
# 1. Login → Select brand
# 2. Navigate to daily sales dashboard
# 3. Check if restaurant dropdown appears (if >1 restaurant)
# 4. Select restaurant
# 5. Check if store dropdown populates
# 6. Select store
```

---

## 🐛 Troubleshooting

### Issue: "Cannot find module '@/lib/api/stores'"
**Solution:** Use relative imports instead:
```typescript
import { fetchStores } from "../../../lib/api/stores";
```

### Issue: No restaurants showing
**Check:**
- User has `franchisee_id` set in database
- Franchisee owns stores or has granted access
- Stores are active (`is_active = true`)
- Brand key matches selected brand

### Issue: Stores not loading
**Check:**
- Restaurant is selected
- API call includes correct brand parameter
- Network tab shows successful API response
- Console for any JavaScript errors

### Issue: Wrong stores showing
**Check:**
- Selected brand in localStorage
- User's franchisee_id
- Store ownership in database
- Granted access hasn't expired

---

## 📊 Database Queries

### Check User Access
```sql
-- Get user's franchisee
SELECT franchisee_id FROM users WHERE id = {userId};

-- Get owned stores
SELECT * FROM stores 
WHERE owner_franchisee_id = {franchiseeId} 
  AND brand_key = '{brandKey}'
  AND is_active = true;

-- Get granted stores
SELECT s.* FROM stores s
JOIN franchisee_store_access fsa ON s.id = fsa.store_id
WHERE fsa.franchisee_id = {franchiseeId}
  AND s.brand_key = '{brandKey}'
  AND s.is_active = true
  AND (fsa.expires_at IS NULL OR fsa.expires_at > NOW());
```

---

## 📦 Type Definitions

```typescript
// Restaurant type
type Restaurant = {
  restaurant_id: string;    // e.g., "RT001"
  name: string;             // e.g., "Rusty Taco Downtown"
  store_count: number;      // e.g., 5
};

// Store type
type Store = {
  id: number;               // Database ID
  store_id: string;         // Business ID (e.g., "12345")
  restaurant_id: string;    // Parent restaurant (e.g., "RT001")
  brand_key: string;        // e.g., "rusty_taco"
  name: string;             // e.g., "Store Downtown"
  is_active: boolean;       // Active status
};
```

---

## 🎯 Common Use Cases

### Use Case 1: Filter API Call by Store
```typescript
const selectedBrand = getSelectedBrand();
const storeIds = selectedStores; // ["12345", "67890"]

// Pass to your API endpoint
const data = await fetch(`/api/sales?brand=${selectedBrand}&stores=${storeIds.join(',')}`);
```

### Use Case 2: Display Selected Filter
```tsx
{selectedStores.length > 0 && (
  <div className="alert alert-info">
    Showing data for {selectedStores.length} store(s)
  </div>
)}
```

### Use Case 3: Clear All Filters
```typescript
const clearFilters = () => {
  setSelectedRestaurant("");
  setSelectedStores([]);
  // Optionally refresh data
};
```

---

## 🔗 Related Documentation
- [STORE_FILTERING.md](./STORE_FILTERING.md) - Full implementation guide
- [STORE_FILTERING_SUMMARY.md](./STORE_FILTERING_SUMMARY.md) - Implementation summary
- [BRAND_SELECTION.md](./BRAND_SELECTION.md) - Brand selection flow
- [NEON_DB_SCHEMA.md](./NEON_DB_SCHEMA.md) - Database schema

---

## 💡 Pro Tips

1. **Always clear store selection when restaurant changes** to avoid showing stale data
2. **Use loading states** to prevent user interaction during API calls
3. **Handle "All Stores" option** by passing empty array or not filtering
4. **Cache restaurant list** - it rarely changes during a session
5. **Validate selected brand exists** before API calls
6. **Consider localStorage** for persisting last selected restaurant/store

---

## 🚀 Ready to Use!

The store filtering system is now fully implemented and ready to use across all dashboards. Simply follow the patterns above to add filtering to any new dashboard component.
