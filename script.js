// KitchenMate Application Logic — Stage 5: Bigger Collection, Custom Recipes, Cook Mode & Quality Check
// Plain JavaScript — no dependencies, safe DOM construction, v5 versioned storage.

(function () {
  'use strict';

  const STORAGE_KEY = 'kitchenmate_state_v1';
  const DATA_VERSION = 5;
  const MAX_SUGGESTIONS = 5;
  const MIN_SUGGESTIONS = 3;
  const SURPRISE_MIN_RATIO = 0.6;
  const AVOID_REPEAT_DAYS = 3;
  const MAX_IMPORT_BYTES = 8 * 1024 * 1024;
  const MAX_PHOTO_DATA_URL_LEN = 450 * 1024;
  const PHOTO_TARGET_WIDTH = 600;
  const PHOTO_JPEG_QUALITY = 0.76;
  const USE_SOON_DAYS = 3;
  const UNDO_TIMEOUT_MS = 8000;
  const PLAN_DAYS = 7;

  const PLANNER_SLOTS = ['Breakfast', 'Lunch', 'Snack', 'Dinner'];
  const SHOPPING_CATEGORIES = [
    'Vegetables',
    'Grains & Pulses',
    'Dairy & Eggs',
    'Spices',
    'Others'
  ];
  const INGREDIENT_UNITS = ['', 'cup', 'tbsp', 'tsp', 'g', 'ml', 'slices', 'cloves', 'sprig', 'packs'];
  const VALID_SERVINGS = new Set([1, 2, 4, 6]);
  const VALID_SCREENS = new Set(['meals', 'my-recipes', 'planner', 'shopping', 'settings']);
  const VALID_MEALS = new Set(['All', 'Breakfast', 'Lunch', 'Snack', 'Dinner']);
  const VALID_DIETS = new Set(['All', 'Veg', 'Egg', 'Non-veg']);
  const VALID_RECIPE_DIETS = new Set(['Veg', 'Egg', 'Non-veg']);
  const VALID_TIMES = new Set(['any', 'under15', 'under30']);
  const VALID_SPICES = new Set(['any', 'mild', 'medium', 'spicy']);
  const VALID_RECIPE_SPICES = new Set(['mild', 'medium', 'spicy']);
  const VALID_TAGS = new Set(['any', 'quick', 'leftover', 'healthy', 'festival', 'tamil-nadu']);
  const VALID_SORTS = new Set(['recent', 'expiry', 'az']);

  const data = window.KITCHENMATE_DATA;
  if (!data) return;

  const synonymsData = window.KITCHENMATE_SYNONYMS || { groups: [] };

  function cleanText(str) {
    return String(str || '').trim().replace(/\s+/g, ' ');
  }

  function cleanKey(str) {
    return cleanText(str).toLowerCase();
  }

  // Build synonym lookup maps
  const aliasToCanonicalKey = new Map();
  const canonicalDisplayMap = new Map();
  const canonicalSearchTerms = new Map();

  function registerSynonymGroup(canonicalName, aliases) {
    const canonDisplay = cleanText(canonicalName);
    const canonKey = cleanKey(canonDisplay);
    if (!canonKey) return;

    if (!canonicalDisplayMap.has(canonKey)) {
      canonicalDisplayMap.set(canonKey, canonDisplay);
    }
    if (!canonicalSearchTerms.has(canonKey)) {
      canonicalSearchTerms.set(canonKey, new Set([canonKey]));
    }

    const terms = canonicalSearchTerms.get(canonKey);
    aliasToCanonicalKey.set(canonKey, canonKey);
    for (const rawAlias of aliases || []) {
      const aliasKey = cleanKey(rawAlias);
      if (!aliasKey) continue;
      aliasToCanonicalKey.set(aliasKey, canonKey);
      terms.add(aliasKey);
    }
  }

  for (const group of synonymsData.groups || []) {
    registerSynonymGroup(group.canonical, group.aliases);
  }

  for (const [alias, target] of Object.entries(data.ingredientAliases || {})) {
    const targetKey = cleanKey(target);
    const canonKey = aliasToCanonicalKey.get(targetKey) || targetKey;
    const canonDisplay = canonicalDisplayMap.get(canonKey) || cleanText(target);
    registerSynonymGroup(canonDisplay, [alias, target]);
  }

  const builtInMap = new Map();
  for (const group of data.ingredientGroups) {
    for (const item of group.items) {
      const norm = normalizeIngredient(item);
      builtInMap.set(norm, item);
      if (!canonicalDisplayMap.has(norm)) {
        canonicalDisplayMap.set(norm, item);
      }
      if (!canonicalSearchTerms.has(norm)) {
        canonicalSearchTerms.set(norm, new Set([cleanKey(item)]));
      }
    }
  }

  const categoryMap = new Map();
  for (const [key, cat] of Object.entries(data.ingredientCategories || {})) {
    categoryMap.set(normalizeIngredient(key), cat);
  }

  const stapleSet = new Set(data.pantryStaples.map((s) => normalizeIngredient(s)));
  const builtInRecipeIds = new Set(data.recipes.map((r) => r.id));

  function normalizeIngredient(str) {
    const cleaned = cleanKey(str);
    return aliasToCanonicalKey.get(cleaned) || cleaned;
  }

  function formatDisplayName(str) {
    return cleanText(str)
      .split(' ')
      .filter(Boolean)
      .map((word) => word.charAt(0).toUpperCase() + word.slice(1).toLowerCase())
      .join(' ');
  }

  function resolveDisplayName(rawName) {
    const norm = normalizeIngredient(rawName);
    if (builtInMap.has(norm)) return builtInMap.get(norm);
    if (canonicalDisplayMap.has(norm)) return canonicalDisplayMap.get(norm);
    return formatDisplayName(rawName);
  }

  function getIngredientCategory(nameOrNorm) {
    const norm = normalizeIngredient(nameOrNorm);
    const cat = categoryMap.get(norm);
    if (cat && SHOPPING_CATEGORIES.includes(cat)) return cat;
    return 'Others';
  }

  function matchesSearchQuery(itemName, rawQuery) {
    const q = cleanKey(rawQuery);
    if (!q) return true;
    const rawLower = cleanKey(itemName);
    if (rawLower.includes(q)) return true;

    const norm = normalizeIngredient(itemName);
    if (norm.includes(q)) return true;

    const terms = canonicalSearchTerms.get(norm);
    if (terms) {
      for (const term of terms) {
        if (term.includes(q)) return true;
      }
    }
    return false;
  }

  // Dynamic combined recipe catalog (built-in + user recipes)
  function getAllRecipes() {
    return [...data.recipes, ...(state ? state.userRecipes : [])];
  }

  function getRecipeById(id) {
    if (!id) return null;
    const builtIn = data.recipes.find((r) => r.id === id);
    if (builtIn) return builtIn;
    if (state && Array.isArray(state.userRecipes)) {
      return state.userRecipes.find((r) => r.id === id) || null;
    }
    return null;
  }

  function getRecipeIdByName(name) {
    const target = cleanKey(name);
    for (const r of getAllRecipes()) {
      if (cleanKey(r.name) === target) return r.id;
    }
    return '';
  }

  // Local calendar date helpers
  function dateToKey(dt) {
    const y = dt.getFullYear();
    const m = String(dt.getMonth() + 1).padStart(2, '0');
    const d = String(dt.getDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
  }

  function getTodayKey() {
    return dateToKey(new Date());
  }

  function getNext7Days() {
    const days = [];
    const now = new Date();
    const base = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    for (let i = 0; i < PLAN_DAYS; i += 1) {
      const dt = new Date(base);
      dt.setDate(base.getDate() + i);
      const key = dateToKey(dt);
      const weekday = dt.toLocaleDateString(undefined, { weekday: 'short' });
      const monthDay = dt.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
      days.push({
        dateKey: key,
        isToday: i === 0,
        label: i === 0 ? `Today (${weekday}, ${monthDay})` : `${weekday}, ${monthDay}`,
        shortLabel: i === 0 ? 'Today' : `${weekday} ${monthDay}`
      });
    }
    return days;
  }

  function parseLocalDate(dateStr) {
    if (typeof dateStr !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) {
      return null;
    }
    const [y, m, d] = dateStr.split('-').map(Number);
    const dt = new Date(y, m - 1, d);
    if (
      Number.isNaN(dt.getTime()) ||
      dt.getFullYear() !== y ||
      dt.getMonth() !== m - 1 ||
      dt.getDate() !== d
    ) {
      return null;
    }
    return dt;
  }

  function getDaysDiffFromToday(dateStr) {
    const dt = parseLocalDate(dateStr);
    if (!dt) return null;
    const now = new Date();
    const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    return Math.round((dt.getTime() - today.getTime()) / 86400000);
  }

  function getExpiryInfo(expiryDate) {
    const daysLeft = getDaysDiffFromToday(expiryDate);
    if (daysLeft === null) {
      return { status: 'none', daysLeft: null, label: '' };
    }
    if (daysLeft < 0) {
      const ago = Math.abs(daysLeft);
      return {
        status: 'expired',
        daysLeft,
        label: ago === 1 ? 'Expired yesterday' : `Expired ${ago} days ago`
      };
    }
    if (daysLeft === 0) {
      return { status: 'use-soon', daysLeft, label: 'Expires today' };
    }
    if (daysLeft === 1) {
      return { status: 'use-soon', daysLeft, label: 'Expires tomorrow' };
    }
    if (daysLeft <= USE_SOON_DAYS) {
      return { status: 'use-soon', daysLeft, label: `Expires in ${daysLeft} days` };
    }
    const dt = parseLocalDate(expiryDate);
    const shortDate = dt
      ? dt.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })
      : expiryDate;
    return { status: 'fresh', daysLeft, label: `Expires ${shortDate}` };
  }

  function formatDateLabel(dateKey) {
    if (dateKey === getTodayKey()) return 'Today';
    const dt = parseLocalDate(dateKey);
    if (!dt) return dateKey;
    return dt.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
  }

  // Servings scaling & sensible rounding
  function roundScaledAmount(rawAmount, unit, ingredientName) {
    const u = cleanKey(unit);
    if (u === 'g' || u === 'ml') {
      const step = 5;
      return Math.max(step, Math.round(rawAmount / step) * step);
    }
    if (u === 'cup' || u === 'tbsp' || u === 'tsp') {
      return Math.max(0.25, Math.round(rawAmount * 4) / 4);
    }
    const norm = normalizeIngredient(ingredientName || '');
    if (norm === 'eggs') {
      return Math.max(1, Math.round(rawAmount));
    }
    return Math.max(0.5, Math.round(rawAmount * 2) / 2);
  }

  function formatNumberClean(num) {
    const rounded = Math.round(num * 100) / 100;
    return String(rounded);
  }

  function formatUnitLabel(amount, unit) {
    if (!unit) return '';
    if (unit === 'sprig' && amount > 1) return 'sprigs';
    if (unit === 'sprigs' && amount <= 1) return 'sprig';
    if (unit === 'slice' && amount > 1) return 'slices';
    if (unit === 'slices' && amount <= 1) return 'slice';
    if (unit === 'clove' && amount > 1) return 'cloves';
    if (unit === 'cloves' && amount <= 1) return 'clove';
    if (unit === 'pack' && amount > 1) return 'packs';
    if (unit === 'packs' && amount <= 1) return 'pack';
    if (unit === 'cup' && amount > 1) return 'cups';
    return unit;
  }

  function getScaledIngredientSpec(recipe, ingredientName, targetServings) {
    if (!recipe || !recipe.ingredientQuantities) return null;
    const base = recipe.ingredientQuantities[ingredientName];
    if (!base || typeof base.amount !== 'number') return null;

    const baseServings = recipe.defaultServings || 2;
    const servings = VALID_SERVINGS.has(targetServings) ? targetServings : baseServings;
    const rawAmount = base.amount * (servings / baseServings);
    const amount = roundScaledAmount(rawAmount, base.unit || '', ingredientName);
    const unit = base.unit || '';
    const unitText = formatUnitLabel(amount, unit);
    const displayText = unitText ? `${formatNumberClean(amount)} ${unitText}` : formatNumberClean(amount);
    return { amount, unit, displayText };
  }

  function getDefaultState() {
    return {
      version: DATA_VERSION,
      activeScreen: 'meals',
      pantryItems: [],
      customIngredients: [],
      sortBy: 'recent',
      mealFilter: 'All',
      dietFilter: 'All',
      timeFilter: 'any',
      spiceFilter: 'any',
      tagFilter: 'any',
      userRecipes: [],
      favourites: [],
      hiddenRecipes: [],
      customPhotos: {},
      dishServings: {},
      weeklyPlan: {},
      shoppingManual: [],
      shoppingChecked: {},
      shoppingRemoved: [],
      history: []
    };
  }

  // Safe localStorage wrappers
  function safeStorageRead(key) {
    try {
      const storage = window.localStorage;
      if (!storage) return { ok: false, reason: 'unavailable', value: null };
      const value = storage.getItem(key);
      return { ok: true, value };
    } catch {
      return { ok: false, reason: 'blocked', value: null };
    }
  }

  function safeStorageWrite(key, value) {
    try {
      const storage = window.localStorage;
      if (!storage) return { ok: false, reason: 'unavailable' };
      storage.setItem(key, value);
      return { ok: true };
    } catch (err) {
      const isQuota =
        err && (err.name === 'QuotaExceededError' || err.code === 22 || err.code === 1014);
      return { ok: false, reason: isQuota ? 'quota' : 'blocked' };
    }
  }

  function safeStorageRemove(key) {
    try {
      const storage = window.localStorage;
      if (!storage) return { ok: false, reason: 'unavailable' };
      storage.removeItem(key);
      return { ok: true };
    } catch {
      return { ok: false, reason: 'blocked' };
    }
  }

  function sanitizeCustomList(list) {
    if (!Array.isArray(list)) return [];
    const seen = new Set();
    const result = [];
    for (const rawItem of list) {
      if (typeof rawItem !== 'string') continue;
      const cleaned = cleanText(rawItem);
      if (!cleaned) continue;
      const norm = normalizeIngredient(cleaned);
      if (stapleSet.has(norm) || builtInMap.has(norm) || seen.has(norm)) continue;
      seen.add(norm);
      result.push(resolveDisplayName(cleaned));
    }
    return result;
  }

  function sanitizePantryItems(rawItems) {
    if (!Array.isArray(rawItems)) return [];
    const seen = new Set();
    const result = [];
    const baseTime = Date.now();

    for (let i = 0; i < rawItems.length; i += 1) {
      const entry = rawItems[i];
      let name = '';
      let quantity = '';
      let expiryDate = '';
      let addedAt = baseTime - i;
      let id = '';

      if (typeof entry === 'string') {
        name = cleanText(entry);
      } else if (entry && typeof entry === 'object' && !Array.isArray(entry)) {
        name = cleanText(entry.name);
        quantity = typeof entry.quantity === 'string' ? cleanText(entry.quantity).slice(0, 25) : '';
        expiryDate =
          typeof entry.expiryDate === 'string' && parseLocalDate(entry.expiryDate)
            ? entry.expiryDate
            : '';
        if (typeof entry.addedAt === 'number' && Number.isFinite(entry.addedAt)) {
          addedAt = entry.addedAt;
        }
        if (typeof entry.id === 'string' && cleanText(entry.id)) {
          id = cleanText(entry.id);
        }
      }

      if (!name) continue;
      const norm = normalizeIngredient(name);
      if (stapleSet.has(norm) || seen.has(norm)) continue;
      seen.add(norm);

      const displayName = resolveDisplayName(name);
      result.push({
        id: id || `pantry-${norm}-${addedAt}`,
        name: displayName,
        quantity,
        expiryDate,
        addedAt
      });
    }
    return result;
  }

  function getThemeForDiet(diet) {
    if (diet === 'Egg') return 'egg';
    if (diet === 'Non-veg') return 'nonveg';
    return 'curry';
  }

  function sanitizeUserRecipes(list) {
    if (!Array.isArray(list)) return [];
    const seenIds = new Set(builtInRecipeIds);
    const seenNames = new Set(data.recipes.map((r) => cleanKey(r.name)));
    const result = [];

    for (let i = 0; i < list.length; i += 1) {
      const r = list[i];
      if (!r || typeof r !== 'object' || Array.isArray(r)) continue;
      const name = cleanText(r.name);
      if (!name || seenNames.has(cleanKey(name))) continue;

      let id = typeof r.id === 'string' ? cleanKey(r.id).replace(/[^a-z0-9-]+/g, '-') : '';
      if (!id || !id.startsWith('user-')) {
        id = `user-${name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'dish'}-${i}`;
      }
      if (seenIds.has(id)) continue;

      const ingredients = [];
      const ingredientQuantities = {};
      if (Array.isArray(r.ingredients)) {
        for (const rawIng of r.ingredients) {
          const cleanedIng = cleanText(rawIng);
          if (!cleanedIng) continue;
          const displayIng = resolveDisplayName(cleanedIng);
          if (!ingredients.includes(displayIng)) {
            ingredients.push(displayIng);
            const qSpec = r.ingredientQuantities && r.ingredientQuantities[rawIng];
            const amt =
              qSpec && typeof qSpec.amount === 'number' && qSpec.amount > 0 ? qSpec.amount : 1;
            const unit = qSpec && typeof qSpec.unit === 'string' ? cleanText(qSpec.unit) : '';
            ingredientQuantities[displayIng] = { amount: amt, unit };
          }
        }
      }

      const steps = Array.isArray(r.steps)
        ? r.steps.map((s) => cleanText(s)).filter(Boolean)
        : [];
      if (ingredients.length === 0 || steps.length === 0) continue;

      const mealTypes = Array.isArray(r.mealTypes)
        ? r.mealTypes.filter((m) => ['Breakfast', 'Lunch', 'Snack', 'Dinner'].includes(m))
        : [];
      const diet = VALID_RECIPE_DIETS.has(r.diet) ? r.diet : 'Veg';
      const spiceLevel = VALID_RECIPE_SPICES.has(r.spiceLevel) ? r.spiceLevel : 'medium';
      const timeMinutes =
        typeof r.timeMinutes === 'number' && r.timeMinutes > 0 && r.timeMinutes <= 300
          ? Math.round(r.timeMinutes)
          : 20;
      const defaultServings = VALID_SERVINGS.has(Number(r.defaultServings))
        ? Number(r.defaultServings)
        : 2;
      const tags = Array.isArray(r.tags)
        ? r.tags.filter((t) => VALID_TAGS.has(t) && t !== 'any')
        : [];

      seenIds.add(id);
      seenNames.add(cleanKey(name));

      result.push({
        id,
        name,
        tamilName: typeof r.tamilName === 'string' ? cleanText(r.tamilName) : '',
        emoji: typeof r.emoji === 'string' && cleanText(r.emoji) ? cleanText(r.emoji) : '🍲',
        theme: getThemeForDiet(diet),
        mealTypes: mealTypes.length > 0 ? mealTypes : ['Lunch'],
        diet,
        spiceLevel,
        time: `${timeMinutes} mins`,
        timeMinutes,
        defaultServings,
        tags,
        ingredients,
        ingredientQuantities,
        steps,
        isUserRecipe: true
      });
    }
    return result;
  }

  function sanitizeRecipeIdList(list, validRecipeIds) {
    if (!Array.isArray(list)) return [];
    const seen = new Set();
    const result = [];
    for (const id of list) {
      if (typeof id !== 'string') continue;
      if (!validRecipeIds.has(id) || seen.has(id)) continue;
      seen.add(id);
      result.push(id);
    }
    return result;
  }

  function isSafeImageDataUrl(str) {
    return (
      typeof str === 'string' &&
      str.length <= MAX_PHOTO_DATA_URL_LEN &&
      /^data:image\/(jpeg|jpg|png|webp);base64,[A-Za-z0-9+/=]+$/i.test(str)
    );
  }

  function sanitizeCustomPhotos(rawPhotos, validRecipeIds) {
    if (!rawPhotos || typeof rawPhotos !== 'object' || Array.isArray(rawPhotos)) return {};
    const result = {};
    for (const [id, dataUrl] of Object.entries(rawPhotos)) {
      if (!validRecipeIds.has(id)) continue;
      if (isSafeImageDataUrl(dataUrl)) {
        result[id] = dataUrl;
      }
    }
    return result;
  }

  function sanitizeDishServings(rawMap, validRecipeIds) {
    if (!rawMap || typeof rawMap !== 'object' || Array.isArray(rawMap)) return {};
    const result = {};
    for (const [id, val] of Object.entries(rawMap)) {
      if (!validRecipeIds.has(id)) continue;
      const num = Number(val);
      if (VALID_SERVINGS.has(num)) result[id] = num;
    }
    return result;
  }

  function sanitizeWeeklyPlan(rawPlan, validRecipeIds) {
    if (!rawPlan || typeof rawPlan !== 'object' || Array.isArray(rawPlan)) return {};
    const result = {};
    for (const [dateKey, dayObj] of Object.entries(rawPlan)) {
      if (!parseLocalDate(dateKey)) continue;
      if (!dayObj || typeof dayObj !== 'object' || Array.isArray(dayObj)) continue;
      const cleanDay = {};
      for (const slot of PLANNER_SLOTS) {
        const entry = dayObj[slot];
        if (!entry || typeof entry !== 'object') continue;
        if (typeof entry.recipeId !== 'string' || !validRecipeIds.has(entry.recipeId)) continue;
        const serv = Number(entry.servings);
        cleanDay[slot] = {
          recipeId: entry.recipeId,
          servings: VALID_SERVINGS.has(serv) ? serv : 2,
          cooked: Boolean(entry.cooked)
        };
      }
      if (Object.keys(cleanDay).length > 0) {
        result[dateKey] = cleanDay;
      }
    }
    return result;
  }

  function sanitizeManualShopping(list) {
    if (!Array.isArray(list)) return [];
    const seenIds = new Set();
    const result = [];
    for (let i = 0; i < list.length; i += 1) {
      const item = list[i];
      if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
      const name = cleanText(item.name);
      if (!name) continue;
      const id =
        typeof item.id === 'string' && cleanText(item.id)
          ? cleanText(item.id)
          : `manual-${Date.now()}-${i}`;
      if (seenIds.has(id)) continue;
      seenIds.add(id);
      const category = SHOPPING_CATEGORIES.includes(item.category)
        ? item.category
        : getIngredientCategory(name);
      result.push({
        id,
        name: resolveDisplayName(name),
        quantity: typeof item.quantity === 'string' ? cleanText(item.quantity).slice(0, 25) : '',
        category
      });
    }
    return result;
  }

  function sanitizeCheckedMap(rawObj) {
    if (!rawObj || typeof rawObj !== 'object' || Array.isArray(rawObj)) return {};
    const result = {};
    for (const [k, v] of Object.entries(rawObj)) {
      if (typeof k === 'string' && k && v === true) {
        result[k] = true;
      }
    }
    return result;
  }

  function sanitizeStringKeyList(list) {
    if (!Array.isArray(list)) return [];
    const seen = new Set();
    const res = [];
    for (const item of list) {
      if (typeof item !== 'string') continue;
      const k = cleanKey(item);
      if (!k || seen.has(k)) continue;
      seen.add(k);
      res.push(k);
    }
    return res;
  }

  function sanitizeHistory(list, validRecipeIds, allRecipesList) {
    if (!Array.isArray(list)) return [];
    const nameToId = new Map(allRecipesList.map((r) => [cleanKey(r.name), r.id]));
    const result = [];
    for (const item of list) {
      if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
      const name = cleanText(item.name);
      if (!name) continue;
      const resolvedId =
        typeof item.recipeId === 'string' && validRecipeIds.has(item.recipeId)
          ? item.recipeId
          : nameToId.get(cleanKey(name)) || '';
      result.push({
        entryId:
          typeof item.entryId === 'string' && cleanText(item.entryId)
            ? item.entryId
            : `entry-${result.length}-${Date.now()}`,
        recipeId: resolvedId,
        name,
        diet: typeof item.diet === 'string' && VALID_RECIPE_DIETS.has(item.diet) ? item.diet : 'Veg',
        time: typeof item.time === 'string' && cleanText(item.time) ? cleanText(item.time) : 'Quick meal',
        dateKey:
          typeof item.dateKey === 'string' && parseLocalDate(item.dateKey)
            ? item.dateKey
            : getTodayKey(),
        timeLabel:
          typeof item.timeLabel === 'string' && cleanText(item.timeLabel)
            ? cleanText(item.timeLabel)
            : ''
      });
      if (result.length >= 50) break;
    }
    return result;
  }

  // Migrates v0, v1, v2, v3, v4, and v5 state safely
  function migrateState(raw) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      return null;
    }

    const version = raw.version === undefined ? 0 : Number(raw.version);
    if (!Number.isFinite(version) || version < 0 || version > DATA_VERSION) {
      return null;
    }

    const defaults = getDefaultState();
    let pantryItems;
    if (Array.isArray(raw.pantryItems)) {
      pantryItems = sanitizePantryItems(raw.pantryItems);
    } else if (Array.isArray(raw.selectedIngredients)) {
      pantryItems = sanitizePantryItems(raw.selectedIngredients);
    } else {
      pantryItems = [];
    }

    const customFromPantry = pantryItems
      .map((item) => item.name)
      .filter((name) => !builtInMap.has(normalizeIngredient(name)));
    const customIngredients = sanitizeCustomList([
      ...(Array.isArray(raw.customIngredients) ? raw.customIngredients : []),
      ...customFromPantry
    ]);

    const userRecipes = sanitizeUserRecipes(raw.userRecipes);
    const allRecipesList = [...data.recipes, ...userRecipes];
    const validRecipeIds = new Set(allRecipesList.map((r) => r.id));

    return {
      version: DATA_VERSION,
      activeScreen:
        typeof raw.activeScreen === 'string' && VALID_SCREENS.has(raw.activeScreen)
          ? raw.activeScreen
          : defaults.activeScreen,
      pantryItems,
      customIngredients,
      sortBy:
        typeof raw.sortBy === 'string' && VALID_SORTS.has(raw.sortBy)
          ? raw.sortBy
          : defaults.sortBy,
      mealFilter:
        typeof raw.mealFilter === 'string' && VALID_MEALS.has(raw.mealFilter)
          ? raw.mealFilter
          : defaults.mealFilter,
      dietFilter:
        typeof raw.dietFilter === 'string' && VALID_DIETS.has(raw.dietFilter)
          ? raw.dietFilter
          : defaults.dietFilter,
      timeFilter:
        typeof raw.timeFilter === 'string' && VALID_TIMES.has(raw.timeFilter)
          ? raw.timeFilter
          : defaults.timeFilter,
      spiceFilter:
        typeof raw.spiceFilter === 'string' && VALID_SPICES.has(raw.spiceFilter)
          ? raw.spiceFilter
          : defaults.spiceFilter,
      tagFilter:
        typeof raw.tagFilter === 'string' && VALID_TAGS.has(raw.tagFilter)
          ? raw.tagFilter
          : defaults.tagFilter,
      userRecipes,
      favourites: sanitizeRecipeIdList(raw.favourites, validRecipeIds),
      hiddenRecipes: sanitizeRecipeIdList(raw.hiddenRecipes, validRecipeIds),
      customPhotos: sanitizeCustomPhotos(raw.customPhotos, validRecipeIds),
      dishServings: sanitizeDishServings(raw.dishServings, validRecipeIds),
      weeklyPlan: sanitizeWeeklyPlan(raw.weeklyPlan, validRecipeIds),
      shoppingManual: sanitizeManualShopping(raw.shoppingManual),
      shoppingChecked: sanitizeCheckedMap(raw.shoppingChecked),
      shoppingRemoved: sanitizeStringKeyList(raw.shoppingRemoved),
      history: sanitizeHistory(raw.history, validRecipeIds, allRecipesList)
    };
  }

  let storageNotice = '';

  function loadState() {
    const readRes = safeStorageRead(STORAGE_KEY);
    if (!readRes.ok) {
      storageNotice =
        'Browser storage is blocked or unavailable. KitchenMate works normally, and you can export a backup file below.';
      return getDefaultState();
    }

    if (!readRes.value) {
      return getDefaultState();
    }

    try {
      const parsed = JSON.parse(readRes.value);
      const migrated = migrateState(parsed);
      if (!migrated) {
        storageNotice =
          'Saved data looked invalid, so KitchenMate fell back to safe defaults.';
        return getDefaultState();
      }
      if (parsed.version !== DATA_VERSION) {
        safeStorageWrite(STORAGE_KEY, JSON.stringify(migrated));
      }
      return migrated;
    } catch {
      storageNotice =
        'Saved data was corrupted, so KitchenMate fell back to safe defaults.';
      return getDefaultState();
    }
  }

  function saveState() {
    state.version = DATA_VERSION;
    const writeRes = safeStorageWrite(STORAGE_KEY, JSON.stringify(state));
    if (!writeRes.ok && storageWarningEl) {
      storageWarningEl.hidden = false;
      storageWarningEl.textContent =
        writeRes.reason === 'quota'
          ? 'Browser storage is full (possibly due to saved photos). Remove unused photos or export a backup.'
          : 'Could not save changes to browser storage (blocked or full). Use "Export my data" below to keep a backup.';
    }
    return writeRes;
  }

  let state = loadState();
  let hasSuggested = state.pantryItems.length > 0;
  let searchQuery = '';
  let recipeSearchQuery = '';
  let lastRemovedItem = null;
  let undoTimerId = null;
  let pendingPhotoRecipeId = null;
  let pickerTargetSlot = null;
  let pickerSource = 'suggestions';
  let pickerSearchQuery = '';
  let moveSourceSlot = null;
  let pendingBoughtItem = null;
  let editingUserRecipeId = null;

  // Cook mode state
  let cookModeRecipe = null;
  let cookModeStepIndex = 0;
  let cookModeTimerTotalSec = 0;
  let cookModeTimerLeftSec = 0;
  let cookModeTimerInterval = null;

  // DOM References
  const mainNavGroup = document.getElementById('main-nav-group');
  const navMyRecipesBadge = document.getElementById('nav-my-recipes-badge');
  const navPlannerBadge = document.getElementById('nav-planner-badge');
  const navShoppingBadge = document.getElementById('nav-shopping-badge');
  const screenMeals = document.getElementById('screen-meals');
  const screenMyRecipes = document.getElementById('screen-my-recipes');
  const screenPlanner = document.getElementById('screen-planner');
  const screenShopping = document.getElementById('screen-shopping');
  const screenSettings = document.getElementById('screen-settings');

  const storageWarningEl = document.getElementById('storage-warning');
  const selectedCountEl = document.getElementById('selected-count');
  const clearIngredientsBtn = document.getElementById('clear-ingredients-btn');
  const customForm = document.getElementById('custom-ingredient-form');
  const customInput = document.getElementById('custom-ingredient-input');
  const customQtyInput = document.getElementById('custom-qty-input');
  const customExpiryInput = document.getElementById('custom-expiry-input');
  const customFeedback = document.getElementById('custom-ingredient-feedback');
  const undoBannerEl = document.getElementById('undo-banner');
  const undoMessageEl = document.getElementById('undo-message');
  const undoRemoveBtn = document.getElementById('undo-remove-btn');
  const pantrySearchInput = document.getElementById('pantry-search-input');
  const pantrySortSelect = document.getElementById('pantry-sort-select');
  const pantryEmptyEl = document.getElementById('pantry-empty-state');
  const expiredSectionEl = document.getElementById('expired-section');
  const expiredCountEl = document.getElementById('expired-count');
  const expiredListEl = document.getElementById('expired-list');
  const useSoonSectionEl = document.getElementById('use-soon-section');
  const useSoonCountEl = document.getElementById('use-soon-count');
  const useSoonListEl = document.getElementById('use-soon-list');
  const activePantrySectionEl = document.getElementById('active-pantry-section');
  const activePantryListEl = document.getElementById('active-pantry-list');
  const customWrap = document.getElementById('custom-ingredients-wrap');
  const customListEl = document.getElementById('custom-ingredients-list');
  const ingredientGroupsEl = document.getElementById('ingredient-groups');
  const mealFilterGroup = document.getElementById('meal-filter-group');
  const dietFilterGroup = document.getElementById('diet-filter-group');
  const timeFilterGroup = document.getElementById('time-filter-group');
  const spiceFilterGroup = document.getElementById('spice-filter-group');
  const tagFilterGroup = document.getElementById('tag-filter-group');
  const recipeSearchInput = document.getElementById('recipe-search-input');
  const suggestBtn = document.getElementById('suggest-btn');
  const surpriseBtn = document.getElementById('surprise-btn');
  const suggestionsStatusEl = document.getElementById('suggestions-status');
  const recipesResultsEl = document.getElementById('recipes-results');
  const favouritesCountEl = document.getElementById('favourites-count');
  const favouritesListEl = document.getElementById('favourites-list');
  const historyCountEl = document.getElementById('history-count');
  const clearHistoryBtn = document.getElementById('clear-history-btn');
  const historyListEl = document.getElementById('history-list');

  // My Recipes DOM
  const knownIngredientsDatalist = document.getElementById('known-ingredients-datalist');
  const addRecipeHeading = document.getElementById('add-recipe-heading');
  const userRecipeForm = document.getElementById('user-recipe-form');
  const urNameInput = document.getElementById('ur-name-input');
  const urTamilInput = document.getElementById('ur-tamil-input');
  const urEmojiInput = document.getElementById('ur-emoji-input');
  const urDietSelect = document.getElementById('ur-diet-select');
  const urSpiceSelect = document.getElementById('ur-spice-select');
  const urTimeInput = document.getElementById('ur-time-input');
  const urServingsSelect = document.getElementById('ur-servings-select');
  const urMealChecks = document.getElementById('ur-meal-checks');
  const urTagChecks = document.getElementById('ur-tag-checks');
  const urIngredientsRows = document.getElementById('ur-ingredients-rows');
  const urAddIngBtn = document.getElementById('ur-add-ing-btn');
  const urStepsRows = document.getElementById('ur-steps-rows');
  const urAddStepBtn = document.getElementById('ur-add-step-btn');
  const urSubmitBtn = document.getElementById('ur-submit-btn');
  const urCancelEditBtn = document.getElementById('ur-cancel-edit-btn');
  const urFormFeedback = document.getElementById('ur-form-feedback');
  const myRecipesCountEl = document.getElementById('my-recipes-count');
  const userRecipesListEl = document.getElementById('user-recipes-list');

  // Planner DOM
  const autoPlanBtn = document.getElementById('auto-plan-btn');
  const clearPlanBtn = document.getElementById('clear-plan-btn');
  const plannerFeedbackEl = document.getElementById('planner-feedback');
  const plannerGridEl = document.getElementById('planner-grid');

  // Shopping DOM
  const shoppingCountEl = document.getElementById('shopping-count');
  const copyShoppingBtn = document.getElementById('copy-shopping-btn');
  const printShoppingBtn = document.getElementById('print-shopping-btn');
  const clearBoughtBtn = document.getElementById('clear-bought-btn');
  const manualShoppingForm = document.getElementById('manual-shopping-form');
  const manualShoppingInput = document.getElementById('manual-shopping-input');
  const manualShoppingQty = document.getElementById('manual-shopping-qty');
  const manualShoppingCategory = document.getElementById('manual-shopping-category');
  const shoppingFeedbackEl = document.getElementById('shopping-feedback');
  const shoppingGroupsEl = document.getElementById('shopping-groups');

  // Settings / Backup / Dev Quality Check DOM
  const hiddenCountEl = document.getElementById('hidden-count');
  const hiddenDishesListEl = document.getElementById('hidden-dishes-list');
  const backupVersionLabelEl = document.getElementById('backup-version-label');
  const exportDataBtn = document.getElementById('export-data-btn');
  const importDataBtn = document.getElementById('import-data-btn');
  const importFileInput = document.getElementById('import-file-input');
  const resetAppBtn = document.getElementById('reset-app-btn');
  const backupFeedbackEl = document.getElementById('backup-feedback');
  const runQualityCheckBtn = document.getElementById('run-quality-check-btn');
  const qualityReportOutput = document.getElementById('quality-report-output');
  const recipePhotoInput = document.getElementById('recipe-photo-input');

  // Dialogs
  const cookedDialog = document.getElementById('cooked-dialog');
  const cookedChecklistEl = document.getElementById('cooked-ingredients-checklist');
  const cookedKeepBtn = document.getElementById('cooked-keep-btn');
  const cookedDeductBtn = document.getElementById('cooked-deduct-btn');
  const resetDialog = document.getElementById('reset-dialog');
  const resetCancelBtn = document.getElementById('reset-cancel-btn');
  const resetConfirmBtn = document.getElementById('reset-confirm-btn');

  const pickerDialog = document.getElementById('planner-picker-dialog');
  const pickerSubtitleEl = document.getElementById('picker-dialog-subtitle');
  const pickerCloseBtn = document.getElementById('picker-close-btn');
  const pickerSourceTabs = document.getElementById('picker-source-tabs');
  const pickerSearchInput = document.getElementById('picker-search-input');
  const pickerServingsSelect = document.getElementById('picker-servings-select');
  const pickerDishListEl = document.getElementById('picker-dish-list');

  const moveSlotDialog = document.getElementById('move-slot-dialog');
  const moveDialogTitleEl = document.getElementById('move-dialog-title');
  const moveDialogDescEl = document.getElementById('move-dialog-desc');
  const moveDaySelect = document.getElementById('move-day-select');
  const moveMealSelect = document.getElementById('move-meal-select');
  const moveCancelBtn = document.getElementById('move-cancel-btn');
  const moveConfirmBtn = document.getElementById('move-confirm-btn');

  const boughtPantryDialog = document.getElementById('bought-pantry-dialog');
  const boughtDialogDescEl = document.getElementById('bought-dialog-desc');
  const boughtQtyInput = document.getElementById('bought-qty-input');
  const boughtExpiryInput = document.getElementById('bought-expiry-input');
  const boughtSkipBtn = document.getElementById('bought-skip-btn');
  const boughtAddBtn = document.getElementById('bought-add-btn');

  const cookModeDialog = document.getElementById('cook-mode-dialog');
  const cookModeTitleEl = document.getElementById('cook-mode-title');
  const cookModeSubtitleEl = document.getElementById('cook-mode-subtitle');
  const cookModeCloseBtn = document.getElementById('cook-mode-close-btn');
  const cookModeProgressEl = document.getElementById('cook-mode-progress');
  const cookModeStepTextEl = document.getElementById('cook-mode-step-text');
  const cookModeTimerArea = document.getElementById('cook-mode-timer-area');
  const cookModeTimerDisplay = document.getElementById('cook-mode-timer-display');
  const cookModeTimerToggle = document.getElementById('cook-mode-timer-toggle');
  const cookModeTimerReset = document.getElementById('cook-mode-timer-reset');
  const cookModePrevBtn = document.getElementById('cook-mode-prev-btn');
  const cookModeNextBtn = document.getElementById('cook-mode-next-btn');
  const cookModeFinishBtn = document.getElementById('cook-mode-finish-btn');

  if (storageNotice && storageWarningEl) {
    storageWarningEl.hidden = false;
    storageWarningEl.textContent = storageNotice;
  }

  if (backupVersionLabelEl) {
    backupVersionLabelEl.textContent = `Saved locally in this browser (Data version ${DATA_VERSION}).`;
  }

  if (knownIngredientsDatalist) {
    knownIngredientsDatalist.replaceChildren();
    for (const group of data.ingredientGroups) {
      for (const item of group.items) {
        const opt = document.createElement('option');
        opt.value = item;
        knownIngredientsDatalist.appendChild(opt);
      }
    }
  }

  // Screen Navigation
  function switchScreen(screenName) {
    const next = VALID_SCREENS.has(screenName) ? screenName : 'meals';
    state.activeScreen = next;
    saveState();

    if (screenMeals) screenMeals.hidden = next !== 'meals';
    if (screenMyRecipes) screenMyRecipes.hidden = next !== 'my-recipes';
    if (screenPlanner) screenPlanner.hidden = next !== 'planner';
    if (screenShopping) screenShopping.hidden = next !== 'shopping';
    if (screenSettings) screenSettings.hidden = next !== 'settings';

    if (mainNavGroup) {
      mainNavGroup.querySelectorAll('[data-screen]').forEach((btn) => {
        btn.setAttribute('aria-pressed', btn.dataset.screen === next ? 'true' : 'false');
      });
    }
  }

  function updateNavBadges(shoppingItemCount) {
    if (navMyRecipesBadge) {
      navMyRecipesBadge.textContent = String(state.userRecipes.length);
    }
    if (navPlannerBadge) {
      const days = getNext7Days();
      let plannedCount = 0;
      for (const day of days) {
        const dayObj = state.weeklyPlan[day.dateKey];
        if (!dayObj) continue;
        for (const slot of PLANNER_SLOTS) {
          if (dayObj[slot]) plannedCount += 1;
        }
      }
      navPlannerBadge.textContent = String(plannedCount);
    }
    if (navShoppingBadge) {
      navShoppingBadge.textContent = String(shoppingItemCount);
    }
  }

  function getPantryMap() {
    const map = new Map();
    for (const item of state.pantryItems) {
      map.set(normalizeIngredient(item.name), item);
    }
    return map;
  }

  function getActivePantryMap() {
    const map = new Map();
    for (const item of state.pantryItems) {
      const info = getExpiryInfo(item.expiryDate);
      if (info.status === 'expired') continue;
      map.set(normalizeIngredient(item.name), item);
    }
    return map;
  }

  function setCustomFeedback(message, isError) {
    customFeedback.textContent = message;
    customFeedback.classList.toggle('is-error', Boolean(isError));
  }

  function setUserRecipeFeedback(message, isError) {
    if (!urFormFeedback) return;
    urFormFeedback.textContent = message;
    urFormFeedback.classList.toggle('is-error', Boolean(isError));
  }

  function setPlannerFeedback(message, isError) {
    if (!plannerFeedbackEl) return;
    plannerFeedbackEl.textContent = message;
    plannerFeedbackEl.classList.toggle('is-error', Boolean(isError));
  }

  function setShoppingFeedback(message, isError) {
    if (!shoppingFeedbackEl) return;
    shoppingFeedbackEl.textContent = message;
    shoppingFeedbackEl.classList.toggle('is-error', Boolean(isError));
  }

  function setBackupFeedback(message, isError) {
    if (!backupFeedbackEl) return;
    backupFeedbackEl.textContent = message;
    backupFeedbackEl.classList.toggle('is-error', Boolean(isError));
  }

  function clearUndoBanner() {
    lastRemovedItem = null;
    if (undoTimerId) {
      window.clearTimeout(undoTimerId);
      undoTimerId = null;
    }
    if (undoBannerEl) {
      undoBannerEl.hidden = true;
    }
  }

  function showUndoBanner(item) {
    if (undoTimerId) {
      window.clearTimeout(undoTimerId);
    }
    lastRemovedItem = { ...item };
    if (undoMessageEl && undoBannerEl) {
      undoMessageEl.textContent = `Removed "${item.name}" from your pantry.`;
      undoBannerEl.hidden = false;
    }
    undoTimerId = window.setTimeout(() => {
      clearUndoBanner();
    }, UNDO_TIMEOUT_MS);
  }

  function removePantryItem(item, allowUndo) {
    const norm = normalizeIngredient(item.name);
    state.pantryItems = state.pantryItems.filter(
      (entry) => normalizeIngredient(entry.name) !== norm
    );
    saveState();
    if (allowUndo) {
      showUndoBanner(item);
    }
    renderPantryAndChips();
    renderShoppingList();
    if (hasSuggested) {
      renderSuggestions();
    }
  }

  function addOrTogglePantryItem(name, options) {
    const opts = options || {};
    const norm = normalizeIngredient(name);
    const existingIndex = state.pantryItems.findIndex(
      (entry) => normalizeIngredient(entry.name) === norm
    );

    if (existingIndex >= 0 && opts.toggleIfExists) {
      const existing = state.pantryItems[existingIndex];
      removePantryItem(existing, true);
      return;
    }

    const displayName = resolveDisplayName(name);
    const quantity = typeof opts.quantity === 'string' ? cleanText(opts.quantity).slice(0, 25) : '';
    const expiryDate =
      typeof opts.expiryDate === 'string' && parseLocalDate(opts.expiryDate)
        ? opts.expiryDate
        : '';

    if (existingIndex === -1) {
      state.pantryItems.unshift({
        id: `pantry-${norm}-${Date.now()}`,
        name: displayName,
        quantity,
        expiryDate,
        addedAt: Date.now()
      });
    } else if (opts.updateIfExists) {
      const existing = state.pantryItems[existingIndex];
      if (quantity) existing.quantity = quantity;
      if (expiryDate) existing.expiryDate = expiryDate;
    }

    if (!builtInMap.has(norm)) {
      const existsCustom = state.customIngredients.some(
        (c) => normalizeIngredient(c) === norm
      );
      if (!existsCustom) {
        state.customIngredients.push(displayName);
      }
    }

    saveState();
    renderPantryAndChips();
    renderShoppingList();
    if (hasSuggested) {
      renderSuggestions();
    }
  }

  function updatePantryItemDetails(itemId, newQty, newExpiry) {
    const target = state.pantryItems.find((entry) => entry.id === itemId);
    if (!target) return;
    target.quantity = cleanText(newQty).slice(0, 25);
    target.expiryDate = parseLocalDate(newExpiry) ? newExpiry : '';
    saveState();
    renderPantryAndChips();
    renderShoppingList();
    if (hasSuggested) {
      renderSuggestions();
    }
  }

  function handleAddCustomIngredient(event) {
    event.preventDefault();
    const cleanedValue = cleanText(customInput.value);
    const qtyValue = customQtyInput ? cleanText(customQtyInput.value).slice(0, 25) : '';
    const expiryValue =
      customExpiryInput && parseLocalDate(customExpiryInput.value) ? customExpiryInput.value : '';

    if (!cleanedValue) {
      setCustomFeedback('Type an ingredient name first.', true);
      customInput.value = '';
      customInput.focus();
      return;
    }

    const norm = normalizeIngredient(cleanedValue);
    if (stapleSet.has(norm)) {
      const display = formatDisplayName(cleanedValue);
      setCustomFeedback(`${display} is already assumed to be at home.`, false);
      customInput.value = '';
      if (customQtyInput) customQtyInput.value = '';
      if (customExpiryInput) customExpiryInput.value = '';
      return;
    }

    const existing = state.pantryItems.find(
      (entry) => normalizeIngredient(entry.name) === norm
    );

    if (existing) {
      setCustomFeedback(
        `"${existing.name}" is already in your pantry (duplicates ignored). Edit quantity/date on its card below.`,
        true
      );
      customInput.value = '';
      return;
    }

    const displayName = resolveDisplayName(cleanedValue);
    addOrTogglePantryItem(displayName, {
      quantity: qtyValue,
      expiryDate: expiryValue,
      toggleIfExists: false
    });

    const extraParts = [];
    if (qtyValue) extraParts.push(qtyValue);
    if (expiryValue) extraParts.push(getExpiryInfo(expiryValue).label);
    const extraText = extraParts.length ? ` (${extraParts.join(', ')})` : '';
    const aliasNote =
      cleanKey(displayName) !== cleanKey(cleanedValue)
        ? ` — matched "${cleanedValue}" to "${displayName}"`
        : '';

    setCustomFeedback(`Added "${displayName}"${extraText}${aliasNote}.`, false);
    customInput.value = '';
    if (customQtyInput) customQtyInput.value = '';
    if (customExpiryInput) customExpiryInput.value = '';
  }

  function removeCustomChipDefinition(name) {
    const norm = normalizeIngredient(name);
    state.customIngredients = state.customIngredients.filter(
      (item) => normalizeIngredient(item) !== norm
    );
    state.pantryItems = state.pantryItems.filter(
      (item) => normalizeIngredient(item.name) !== norm
    );
    saveState();
    renderPantryAndChips();
    renderShoppingList();
    if (hasSuggested) renderSuggestions();
    setCustomFeedback(`Removed "${name}".`, false);
  }

  function sortPantryItems(items) {
    const copy = [...items];
    if (state.sortBy === 'az') {
      copy.sort((a, b) => a.name.localeCompare(b.name));
    } else if (state.sortBy === 'expiry') {
      copy.sort((a, b) => {
        const da = getDaysDiffFromToday(a.expiryDate);
        const db = getDaysDiffFromToday(b.expiryDate);
        if (da !== null && db !== null) {
          if (da !== db) return da - db;
          return a.name.localeCompare(b.name);
        }
        if (da !== null) return -1;
        if (db !== null) return 1;
        return a.name.localeCompare(b.name);
      });
    } else {
      copy.sort((a, b) => (b.addedAt || 0) - (a.addedAt || 0));
    }
    return copy;
  }

  function createPantryItemCard(item, mode) {
    const info = getExpiryInfo(item.expiryDate);
    const card = document.createElement('div');
    card.className = 'pantry-item-card';
    if (info.status === 'expired') card.classList.add('is-expired');
    if (info.status === 'use-soon') card.classList.add('is-use-soon');

    const top = document.createElement('div');
    top.className = 'pantry-item-top';

    const left = document.createElement('div');
    left.className = 'pantry-item-info';

    const nameEl = document.createElement('span');
    nameEl.className = 'pantry-item-name';
    nameEl.textContent = item.name;
    left.appendChild(nameEl);

    if (item.quantity) {
      const qtyBadge = document.createElement('span');
      qtyBadge.className = 'badge badge-qty';
      qtyBadge.textContent = item.quantity;
      left.appendChild(qtyBadge);
    }

    if (info.status !== 'none') {
      const expBadge = document.createElement('span');
      if (info.status === 'expired') expBadge.className = 'badge badge-expired';
      else if (info.status === 'use-soon') expBadge.className = 'badge badge-use-soon';
      else expBadge.className = 'badge badge-time';
      expBadge.textContent = info.label;
      left.appendChild(expBadge);
    }

    const actions = document.createElement('div');
    actions.className = 'pantry-item-actions';

    const editRow = document.createElement('div');
    editRow.className = 'pantry-edit-row';
    editRow.hidden = true;

    const qtyField = document.createElement('div');
    qtyField.className = 'pantry-edit-field';
    const qtyLabel = document.createElement('label');
    const qtyId = `edit-qty-${mode}-${item.id}`;
    qtyLabel.setAttribute('for', qtyId);
    qtyLabel.className = 'sub-field-label';
    qtyLabel.textContent = 'Quantity';
    const qtyInput = document.createElement('input');
    qtyInput.type = 'text';
    qtyInput.id = qtyId;
    qtyInput.maxLength = 25;
    qtyInput.placeholder = 'e.g. 2 or 500 g';
    qtyInput.value = item.quantity || '';
    qtyField.append(qtyLabel, qtyInput);

    const expField = document.createElement('div');
    expField.className = 'pantry-edit-field';
    const expLabel = document.createElement('label');
    const expId = `edit-exp-${mode}-${item.id}`;
    expLabel.setAttribute('for', expId);
    expLabel.className = 'sub-field-label';
    expLabel.textContent = 'Expiry date';
    const expInput = document.createElement('input');
    expInput.type = 'date';
    expInput.id = expId;
    expInput.value = item.expiryDate || '';
    expField.append(expLabel, expInput);

    const saveEditBtn = document.createElement('button');
    saveEditBtn.type = 'button';
    saveEditBtn.className = 'btn-accent btn-small';
    saveEditBtn.textContent = 'Save';
    saveEditBtn.addEventListener('click', () => {
      updatePantryItemDetails(item.id, qtyInput.value, expInput.value);
    });

    editRow.append(qtyField, expField, saveEditBtn);

    const editBtn = document.createElement('button');
    editBtn.type = 'button';
    editBtn.className = 'btn-secondary btn-small';
    editBtn.setAttribute('aria-expanded', 'false');
    editBtn.textContent = item.quantity || item.expiryDate ? 'Edit' : '+ Qty / Date';
    editBtn.addEventListener('click', () => {
      const expanded = editBtn.getAttribute('aria-expanded') === 'true';
      editBtn.setAttribute('aria-expanded', expanded ? 'false' : 'true');
      editRow.hidden = expanded;
      if (!expanded) qtyInput.focus();
    });

    const removeBtn = document.createElement('button');
    removeBtn.type = 'button';
    if (info.status === 'expired') {
      removeBtn.className = 'btn-danger btn-small';
      removeBtn.textContent = 'Remove';
      removeBtn.setAttribute('aria-label', `Remove expired ${item.name}`);
      removeBtn.addEventListener('click', () => removePantryItem(item, true));
    } else {
      removeBtn.className = 'btn-ran-out';
      removeBtn.textContent = 'I just ran out';
      removeBtn.setAttribute('aria-label', `I just ran out of ${item.name}`);
      removeBtn.addEventListener('click', () => removePantryItem(item, true));
    }

    actions.append(editBtn, removeBtn);
    top.append(left, actions);
    card.append(top, editRow);
    return card;
  }

  function createChipButton(label, selected, onClick) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'chip-btn';
    btn.setAttribute('aria-pressed', selected ? 'true' : 'false');

    if (selected) {
      const check = document.createElement('span');
      check.className = 'chip-check';
      check.setAttribute('aria-hidden', 'true');
      check.textContent = '✓';
      btn.appendChild(check);
    }

    const text = document.createElement('span');
    text.textContent = label;
    btn.appendChild(text);

    btn.addEventListener('click', onClick);
    return btn;
  }

  function renderPantryAndChips() {
    const pantryMap = getPantryMap();
    const totalCount = state.pantryItems.length;
    selectedCountEl.textContent = `${totalCount} in pantry`;
    clearIngredientsBtn.disabled = totalCount === 0;

    if (pantrySortSelect) {
      pantrySortSelect.value = state.sortBy;
    }

    const expiredItems = [];
    const useSoonItems = [];
    const activeItems = [];

    for (const item of state.pantryItems) {
      const info = getExpiryInfo(item.expiryDate);
      if (info.status === 'expired') {
        expiredItems.push(item);
      } else {
        activeItems.push(item);
        if (info.status === 'use-soon') {
          useSoonItems.push(item);
        }
      }
    }

    const filteredExpired = sortPantryItems(expiredItems).filter((it) =>
      matchesSearchQuery(it.name, searchQuery)
    );
    const filteredUseSoon = [...useSoonItems]
      .sort((a, b) => getDaysDiffFromToday(a.expiryDate) - getDaysDiffFromToday(b.expiryDate))
      .filter((it) => matchesSearchQuery(it.name, searchQuery));
    const filteredActive = sortPantryItems(activeItems).filter((it) =>
      matchesSearchQuery(it.name, searchQuery)
    );

    if (pantryEmptyEl) {
      pantryEmptyEl.hidden = totalCount > 0;
    }

    expiredListEl.replaceChildren();
    if (expiredItems.length > 0 && (!searchQuery || filteredExpired.length > 0)) {
      expiredSectionEl.hidden = false;
      expiredCountEl.textContent = `${expiredItems.length} expired`;
      for (const item of filteredExpired) {
        expiredListEl.appendChild(createPantryItemCard(item, 'exp'));
      }
    } else {
      expiredSectionEl.hidden = true;
    }

    useSoonListEl.replaceChildren();
    if (useSoonItems.length > 0 && (!searchQuery || filteredUseSoon.length > 0)) {
      useSoonSectionEl.hidden = false;
      useSoonCountEl.textContent = `${useSoonItems.length} use soon`;
      for (const item of filteredUseSoon) {
        useSoonListEl.appendChild(createPantryItemCard(item, 'soon'));
      }
    } else {
      useSoonSectionEl.hidden = true;
    }

    activePantryListEl.replaceChildren();
    if (activeItems.length > 0) {
      activePantrySectionEl.hidden = false;
      if (filteredActive.length === 0) {
        const noMatch = document.createElement('p');
        noMatch.className = 'empty-state';
        noMatch.textContent = `No pantry items match "${cleanText(searchQuery)}".`;
        activePantryListEl.appendChild(noMatch);
      } else {
        for (const item of filteredActive) {
          activePantryListEl.appendChild(createPantryItemCard(item, 'main'));
        }
      }
    } else {
      activePantrySectionEl.hidden = true;
    }

    customListEl.replaceChildren();
    const visibleCustom = state.customIngredients.filter((name) =>
      matchesSearchQuery(name, searchQuery)
    );
    if (visibleCustom.length > 0) {
      customWrap.hidden = false;
      for (const item of visibleCustom) {
        const selected = pantryMap.has(normalizeIngredient(item));
        const wrap = document.createElement('div');
        wrap.className = selected ? 'custom-chip-wrap' : 'custom-chip-wrap is-unselected';

        const toggleBtn = document.createElement('button');
        toggleBtn.type = 'button';
        toggleBtn.className = 'custom-chip-toggle';
        toggleBtn.setAttribute('aria-pressed', selected ? 'true' : 'false');
        toggleBtn.textContent = selected ? `✓ ${item}` : item;
        toggleBtn.addEventListener('click', () =>
          addOrTogglePantryItem(item, { toggleIfExists: true })
        );

        const removeBtn = document.createElement('button');
        removeBtn.type = 'button';
        removeBtn.className = 'custom-chip-remove';
        removeBtn.setAttribute('aria-label', `Remove ${item}`);
        removeBtn.textContent = '×';
        removeBtn.addEventListener('click', () => removeCustomChipDefinition(item));

        wrap.append(toggleBtn, removeBtn);
        customListEl.appendChild(wrap);
      }
    } else {
      customWrap.hidden = true;
    }

    ingredientGroupsEl.replaceChildren();
    let totalChipsShown = 0;
    for (const group of data.ingredientGroups) {
      const visibleItems = group.items.filter((item) => matchesSearchQuery(item, searchQuery));
      if (visibleItems.length === 0) continue;
      totalChipsShown += visibleItems.length;

      const groupEl = document.createElement('div');
      groupEl.className = 'ingredient-group';

      const heading = document.createElement('h3');
      heading.className = 'group-title';
      heading.textContent = group.label;

      const grid = document.createElement('div');
      grid.className = 'chip-grid';

      for (const item of visibleItems) {
        const selected = pantryMap.has(normalizeIngredient(item));
        grid.appendChild(
          createChipButton(item, selected, () =>
            addOrTogglePantryItem(item, { toggleIfExists: true })
          )
        );
      }

      groupEl.append(heading, grid);
      ingredientGroupsEl.appendChild(groupEl);
    }

    if (searchQuery && totalChipsShown === 0 && visibleCustom.length === 0) {
      const noChips = document.createElement('p');
      noChips.className = 'empty-state';
      noChips.textContent = `No quick-tap ingredients match "${cleanText(searchQuery)}". You can still add it using the box above!`;
      ingredientGroupsEl.appendChild(noChips);
    }
  }

  function renderFilterButtons() {
    mealFilterGroup.querySelectorAll('[data-meal]').forEach((btn) => {
      btn.setAttribute('aria-pressed', btn.dataset.meal === state.mealFilter ? 'true' : 'false');
    });

    dietFilterGroup.querySelectorAll('[data-diet]').forEach((btn) => {
      btn.setAttribute('aria-pressed', btn.dataset.diet === state.dietFilter ? 'true' : 'false');
    });

    if (timeFilterGroup) {
      timeFilterGroup.querySelectorAll('[data-time]').forEach((btn) => {
        btn.setAttribute('aria-pressed', btn.dataset.time === state.timeFilter ? 'true' : 'false');
      });
    }

    if (spiceFilterGroup) {
      spiceFilterGroup.querySelectorAll('[data-spice]').forEach((btn) => {
        btn.setAttribute('aria-pressed', btn.dataset.spice === state.spiceFilter ? 'true' : 'false');
      });
    }

    if (tagFilterGroup) {
      tagFilterGroup.querySelectorAll('[data-tag]').forEach((btn) => {
        btn.setAttribute('aria-pressed', btn.dataset.tag === state.tagFilter ? 'true' : 'false');
      });
    }
  }

  function getRecentlyCookedIdSet() {
    const recentIds = new Set();
    for (const entry of state.history) {
      const diff = getDaysDiffFromToday(entry.dateKey);
      if (diff !== null && diff <= 0 && Math.abs(diff) <= AVOID_REPEAT_DAYS) {
        if (entry.recipeId) {
          recentIds.add(entry.recipeId);
        } else {
          const byName = getRecipeIdByName(entry.name);
          if (byName) recentIds.add(byName);
        }
      }
    }
    return recentIds;
  }

  function scoreRecipe(recipe, activePantryMap, recentIdSet) {
    const have = [];
    const missing = [];
    const usedSoonItems = [];
    const usedPantryItems = [];
    let soonScore = 0;

    for (const ing of recipe.ingredients) {
      const norm = normalizeIngredient(ing);
      if (stapleSet.has(norm)) {
        have.push(ing);
        continue;
      }

      const pantryItem = activePantryMap.get(norm);
      if (pantryItem) {
        have.push(ing);
        usedPantryItems.push(pantryItem);
        const expInfo = getExpiryInfo(pantryItem.expiryDate);
        if (expInfo.status === 'use-soon') {
          usedSoonItems.push({
            name: pantryItem.name,
            daysLeft: expInfo.daysLeft,
            label: expInfo.label.toLowerCase()
          });
          soonScore += USE_SOON_DAYS + 1 - expInfo.daysLeft;
        }
      } else {
        missing.push(ing);
      }
    }

    const total = recipe.ingredients.length || 1;
    const ratio = have.length / total;
    return {
      recipe,
      have,
      missing,
      usedSoonItems,
      usedPantryItems,
      soonScore,
      haveCount: have.length,
      missingCount: missing.length,
      ratio,
      percent: Math.round(ratio * 100),
      cookedRecently: recentIdSet.has(recipe.id)
    };
  }

  function recipeMatchesTextQuery(recipe, query) {
    const q = cleanKey(query);
    if (!q) return true;
    const nameMatch = cleanKey(recipe.name).includes(q);
    const tamilMatch = recipe.tamilName && cleanKey(recipe.tamilName).includes(q);
    return Boolean(nameMatch || tamilMatch);
  }

  function getFilteredAndScoredRecipes(ignoreSuggestionFilters) {
    const hiddenSet = new Set(state.hiddenRecipes);
    const activePantryMap = getActivePantryMap();
    const recentIdSet = getRecentlyCookedIdSet();
    const allRecipes = getAllRecipes();

    const filtered = allRecipes.filter((recipe) => {
      if (hiddenSet.has(recipe.id)) return false;
      if (state.dietFilter !== 'All' && recipe.diet !== state.dietFilter) return false;
      if (!ignoreSuggestionFilters) {
        if (state.mealFilter !== 'All' && !recipe.mealTypes.includes(state.mealFilter)) return false;
        if (state.timeFilter === 'under15' && recipe.timeMinutes > 15) return false;
        if (state.timeFilter === 'under30' && recipe.timeMinutes > 30) return false;
        if (state.spiceFilter !== 'any' && recipe.spiceLevel !== state.spiceFilter) return false;
        if (
          state.tagFilter !== 'any' &&
          (!Array.isArray(recipe.tags) || !recipe.tags.includes(state.tagFilter))
        ) {
          return false;
        }
        if (recipeSearchQuery && !recipeMatchesTextQuery(recipe, recipeSearchQuery)) return false;
      }
      return true;
    });

    const scored = filtered.map((recipe) => scoreRecipe(recipe, activePantryMap, recentIdSet));
    scored.sort((a, b) => {
      if (b.soonScore !== a.soonScore) return b.soonScore - a.soonScore;
      if (b.haveCount !== a.haveCount) return b.haveCount - a.haveCount;
      if (a.missingCount !== b.missingCount) return a.missingCount - b.missingCount;
      if (b.ratio !== a.ratio) return b.ratio - a.ratio;
      if (a.recipe.timeMinutes !== b.recipe.timeMinutes) {
        return a.recipe.timeMinutes - b.recipe.timeMinutes;
      }
      return a.recipe.name.localeCompare(b.recipe.name);
    });

    return { scored, activePantryMap };
  }

  function getDietBadgeClass(diet) {
    if (diet === 'Veg') return 'badge badge-diet-veg';
    if (diet === 'Egg') return 'badge badge-diet-egg';
    return 'badge badge-diet-nonveg';
  }

  function getSpiceBadgeClass(spiceLevel) {
    if (spiceLevel === 'mild') return 'badge badge-spice-mild';
    if (spiceLevel === 'spicy') return 'badge badge-spice-spicy';
    return 'badge badge-spice-medium';
  }

  function formatSpiceLabel(spiceLevel) {
    if (spiceLevel === 'mild') return 'Mild';
    if (spiceLevel === 'spicy') return 'Spicy';
    return 'Medium';
  }

  function formatTagLabel(tag) {
    if (tag === 'tamil-nadu') return 'Tamil Nadu';
    return tag.charAt(0).toUpperCase() + tag.slice(1);
  }

  function createRecipeMedia(recipe, variant) {
    const isCard = variant === 'card';
    const box = document.createElement('div');
    box.className = isCard ? 'recipe-media' : 'saved-thumb';

    const fallback = document.createElement('div');
    const theme = recipe && recipe.theme ? recipe.theme : 'curry';
    fallback.className = `recipe-emoji-fallback theme-${theme}`;
    fallback.setAttribute('aria-hidden', 'true');
    fallback.textContent = recipe && recipe.emoji ? recipe.emoji : '🍽️';
    box.appendChild(fallback);

    if (recipe) {
      const customSrc = state.customPhotos[recipe.id];
      const imgSrc = customSrc || (recipe.isUserRecipe ? '' : `images/${recipe.id}.jpg`);

      if (imgSrc) {
        const img = document.createElement('img');
        img.className = 'recipe-media-img';
        img.loading = 'lazy';
        img.alt = `${recipe.name} dish`;
        img.style.opacity = '0';
        img.addEventListener('error', () => img.remove());
        img.addEventListener('load', () => {
          if (img.naturalWidth === 0) img.remove();
          else img.style.opacity = '1';
        });
        img.src = imgSrc;
        box.appendChild(img);
      }

      if (isCard) {
        const photoBtn = document.createElement('button');
        photoBtn.type = 'button';
        photoBtn.className = 'photo-badge-btn';
        photoBtn.textContent = customSrc ? '📷 Change photo' : '📷 Add photo';
        photoBtn.setAttribute(
          'aria-label',
          customSrc ? `Change photo for ${recipe.name}` : `Add photo for ${recipe.name}`
        );
        photoBtn.addEventListener('click', () => triggerPhotoPicker(recipe.id));
        box.appendChild(photoBtn);

        if (customSrc) {
          const removePhotoBtn = document.createElement('button');
          removePhotoBtn.type = 'button';
          removePhotoBtn.className = 'photo-remove-btn';
          removePhotoBtn.textContent = 'Remove photo';
          removePhotoBtn.setAttribute('aria-label', `Remove custom photo for ${recipe.name}`);
          removePhotoBtn.addEventListener('click', () => removeCustomPhoto(recipe.id));
          box.appendChild(removePhotoBtn);
        }
      }
    }

    return box;
  }

  function triggerPhotoPicker(recipeId) {
    if (!recipePhotoInput) return;
    pendingPhotoRecipeId = recipeId;
    recipePhotoInput.click();
  }

  function removeCustomPhoto(recipeId) {
    if (!state.customPhotos[recipeId]) return;
    delete state.customPhotos[recipeId];
    saveState();
    renderAll();
    setBackupFeedback('Removed custom dish photo.', false);
  }

  function compressImageToDataUrl(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onerror = () => reject(new Error('Could not read image file.'));
      reader.onload = () => {
        const img = new Image();
        img.onerror = () => reject(new Error('Unsupported or invalid image file.'));
        img.onload = () => {
          try {
            const origW = img.naturalWidth || img.width;
            const origH = img.naturalHeight || img.height;
            if (!origW || !origH) {
              reject(new Error('Image has invalid dimensions.'));
              return;
            }
            const scale = origW > PHOTO_TARGET_WIDTH ? PHOTO_TARGET_WIDTH / origW : 1;
            const targetW = Math.max(1, Math.round(origW * scale));
            const targetH = Math.max(1, Math.round(origH * scale));

            const canvas = document.createElement('canvas');
            canvas.width = targetW;
            canvas.height = targetH;
            const ctx = canvas.getContext('2d');
            if (!ctx) {
              reject(new Error('Canvas is unavailable in this browser.'));
              return;
            }
            ctx.fillStyle = '#ffffff';
            ctx.fillRect(0, 0, targetW, targetH);
            ctx.drawImage(img, 0, 0, targetW, targetH);

            const dataUrl = canvas.toDataURL('image/jpeg', PHOTO_JPEG_QUALITY);
            if (!isSafeImageDataUrl(dataUrl)) {
              reject(new Error('Compressed image exceeded size limit.'));
              return;
            }
            resolve(dataUrl);
          } catch (err) {
            reject(err);
          }
        };
        img.src = String(reader.result || '');
      };
      reader.readAsDataURL(file);
    });
  }

  async function handleRecipePhotoSelected(event) {
    const file = event.target.files && event.target.files[0];
    const targetId = pendingPhotoRecipeId;
    pendingPhotoRecipeId = null;
    recipePhotoInput.value = '';

    const recipe = getRecipeById(targetId);
    if (!file || !recipe) return;

    try {
      const compressedUrl = await compressImageToDataUrl(file);
      const previousUrl = state.customPhotos[targetId];
      state.customPhotos[targetId] = compressedUrl;
      const writeRes = saveState();
      if (!writeRes.ok && writeRes.reason === 'quota') {
        if (previousUrl !== undefined) {
          state.customPhotos[targetId] = previousUrl;
        } else {
          delete state.customPhotos[targetId];
        }
        saveState();
        setBackupFeedback(
          'Storage is full! Photo could not be saved. Remove another photo or export a backup.',
          true
        );
        return;
      }

      renderAll();
      setBackupFeedback(`Saved your photo for "${recipe.name}".`, false);
    } catch (err) {
      setBackupFeedback(
        err && err.message ? err.message : 'Could not process that image.',
        true
      );
    }
  }

  function toggleFavourite(recipeId) {
    const idx = state.favourites.indexOf(recipeId);
    if (idx >= 0) {
      state.favourites.splice(idx, 1);
    } else {
      state.favourites.unshift(recipeId);
    }
    saveState();
    renderFavourites();
    if (hasSuggested) {
      syncSuggestionFavButtons();
    }
  }

  function syncSuggestionFavButtons() {
    const favSet = new Set(state.favourites);
    recipesResultsEl.querySelectorAll('[data-fav-id]').forEach((btn) => {
      const isFav = favSet.has(btn.dataset.favId);
      btn.setAttribute('aria-pressed', isFav ? 'true' : 'false');
      btn.textContent = isFav ? '♥ Favourited' : '♡ Favourite';
    });
  }

  function hideRecipe(recipeId) {
    const recipe = getRecipeById(recipeId);
    if (!recipe || state.hiddenRecipes.includes(recipeId)) return;
    state.hiddenRecipes.unshift(recipeId);
    saveState();
    renderHiddenDishes();
    if (hasSuggested) {
      renderSuggestions();
    }
    setBackupFeedback(`Hidden "${recipe.name}". You can unhide it in Settings.`, false);
  }

  function unhideRecipe(recipeId) {
    state.hiddenRecipes = state.hiddenRecipes.filter((id) => id !== recipeId);
    saveState();
    renderHiddenDishes();
    if (hasSuggested) {
      renderSuggestions();
    }
  }

  // =========================================================================
  // COOKING MODE WITH STEP TIMERS
  // =========================================================================

  function stopCookTimer() {
    if (cookModeTimerInterval) {
      window.clearInterval(cookModeTimerInterval);
      cookModeTimerInterval = null;
    }
  }

  function formatTimerMMSS(sec) {
    const m = Math.floor(sec / 60);
    const s = sec % 60;
    return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  }

  function extractStepMinutes(stepText) {
    const match = String(stepText || '').match(/(\d+)\s*(?:to\s*\d+\s*)?(?:minutes?|mins?)\b/i);
    if (!match) return 0;
    const mins = Number(match[1]);
    return Number.isFinite(mins) && mins > 0 && mins <= 180 ? mins : 0;
  }

  function renderCookModeStep() {
    if (!cookModeRecipe) return;
    const total = cookModeRecipe.steps.length;
    const idx = Math.max(0, Math.min(cookModeStepIndex, total - 1));
    cookModeStepIndex = idx;

    const stepText = cookModeRecipe.steps[idx];
    if (cookModeProgressEl) {
      cookModeProgressEl.textContent = `Step ${idx + 1} of ${total}`;
    }
    if (cookModeStepTextEl) {
      cookModeStepTextEl.textContent = stepText;
    }

    stopCookTimer();
    const mins = extractStepMinutes(stepText);
    if (cookModeTimerArea && cookModeTimerDisplay && cookModeTimerToggle) {
      if (mins > 0) {
        cookModeTimerTotalSec = mins * 60;
        cookModeTimerLeftSec = cookModeTimerTotalSec;
        cookModeTimerDisplay.textContent = formatTimerMMSS(cookModeTimerLeftSec);
        cookModeTimerToggle.textContent = 'Start timer';
        cookModeTimerArea.hidden = false;
      } else {
        cookModeTimerTotalSec = 0;
        cookModeTimerLeftSec = 0;
        cookModeTimerArea.hidden = true;
      }
    }

    if (cookModePrevBtn) cookModePrevBtn.disabled = idx === 0;
    if (cookModeNextBtn) cookModeNextBtn.hidden = idx >= total - 1;
    if (cookModeFinishBtn) cookModeFinishBtn.hidden = idx < total - 1;
  }

  function openCookMode(recipe, servings) {
    if (!cookModeDialog || !recipe || !recipe.steps || recipe.steps.length === 0) return;
    cookModeRecipe = recipe;
    cookModeStepIndex = 0;
    if (cookModeTitleEl) cookModeTitleEl.textContent = recipe.name;
    if (cookModeSubtitleEl) {
      cookModeSubtitleEl.textContent = `${servings || recipe.defaultServings || 2} servings • ${recipe.time}`;
    }
    renderCookModeStep();
    if (typeof cookModeDialog.showModal === 'function') {
      cookModeDialog.showModal();
    }
  }

  // =========================================================================
  // COOKED THIS + PANTRY DEDUCTION
  // =========================================================================

  function openCookedDeductDialog(usedPantryItems) {
    if (!cookedDialog || !cookedChecklistEl || usedPantryItems.length === 0) return;

    cookedChecklistEl.replaceChildren();

    for (const item of usedPantryItems) {
      const row = document.createElement('label');
      row.className = 'checklist-row';

      const cb = document.createElement('input');
      cb.type = 'checkbox';
      cb.checked = true;
      cb.value = item.id;

      const labelText = document.createElement('span');
      labelText.textContent = item.quantity ? `${item.name} (${item.quantity})` : item.name;

      row.append(cb, labelText);
      cookedChecklistEl.appendChild(row);
    }

    if (typeof cookedDialog.showModal === 'function') {
      cookedDialog.showModal();
    } else if (
      window.confirm(
        `Remove used ingredients (${usedPantryItems.map((i) => i.name).join(', ')}) from your pantry?`
      )
    ) {
      const removeIds = new Set(usedPantryItems.map((i) => i.id));
      state.pantryItems = state.pantryItems.filter((item) => !removeIds.has(item.id));
      saveState();
      renderPantryAndChips();
      renderShoppingList();
      if (hasSuggested) renderSuggestions();
    }
  }

  function handleCookedThis(recipe, triggerBtn, slotRef) {
    const now = new Date();
    const entry = {
      entryId: `${recipe.id}-${now.getTime()}`,
      recipeId: recipe.id,
      name: recipe.name,
      diet: recipe.diet,
      time: recipe.time,
      dateKey: getTodayKey(),
      timeLabel: now.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })
    };

    state.history.unshift(entry);
    if (state.history.length > 50) {
      state.history = state.history.slice(0, 50);
    }

    if (slotRef && state.weeklyPlan[slotRef.dateKey] && state.weeklyPlan[slotRef.dateKey][slotRef.slotName]) {
      state.weeklyPlan[slotRef.dateKey][slotRef.slotName].cooked = true;
    }

    saveState();
    renderHistory();
    renderPlanner();
    renderShoppingList();

    if (triggerBtn) {
      const original = slotRef ? '✓ Mark as cooked' : '✓ Cooked this';
      triggerBtn.textContent = '✓ Logged!';
      window.setTimeout(() => {
        if (triggerBtn.isConnected) {
          triggerBtn.textContent = original;
        }
      }, 1600);
    }

    const activePantryMap = getActivePantryMap();
    const usedPantryItems = [];
    const seenIds = new Set();
    for (const ing of recipe.ingredients) {
      const norm = normalizeIngredient(ing);
      if (stapleSet.has(norm)) continue;
      const pantryItem = activePantryMap.get(norm);
      if (pantryItem && !seenIds.has(pantryItem.id)) {
        seenIds.add(pantryItem.id);
        usedPantryItems.push(pantryItem);
      }
    }

    if (usedPantryItems.length > 0) {
      openCookedDeductDialog(usedPantryItems);
    }
  }

  function getDishServings(recipeId) {
    const val = state.dishServings[recipeId];
    if (VALID_SERVINGS.has(val)) return val;
    const r = getRecipeById(recipeId);
    return r && VALID_SERVINGS.has(r.defaultServings) ? r.defaultServings : 2;
  }

  function formatIngredientWithQty(recipe, ingName, servings) {
    const spec = getScaledIngredientSpec(recipe, ingName, servings);
    return spec ? `${ingName} (${spec.displayText})` : ingName;
  }

  function buildIngredientTagList(recipe, items, className, emptyText, servings) {
    const ul = document.createElement('ul');
    ul.className = 'ing-tags';
    if (items.length === 0) {
      const li = document.createElement('li');
      li.className = 'ing-tag ing-none';
      li.textContent = emptyText;
      ul.appendChild(li);
      return ul;
    }

    for (const item of items) {
      const li = document.createElement('li');
      li.className = `ing-tag ${className}`;
      li.textContent = formatIngredientWithQty(recipe, item, servings);
      ul.appendChild(li);
    }
    return ul;
  }

  function createRecipeCard(scored) {
    const { recipe, have, missing, usedSoonItems, percent, cookedRecently } = scored;
    const isFav = state.favourites.includes(recipe.id);
    const currentServings = getDishServings(recipe.id);

    const card = document.createElement('article');
    card.className = 'recipe-card';

    card.appendChild(createRecipeMedia(recipe, 'card'));

    const top = document.createElement('div');
    top.className = 'recipe-top';

    const titleWrap = document.createElement('div');
    const title = document.createElement('h3');
    title.className = 'recipe-title';
    title.textContent = recipe.name;
    titleWrap.appendChild(title);

    if (recipe.tamilName) {
      const tamilEl = document.createElement('p');
      tamilEl.className = 'tamil-subtitle';
      tamilEl.textContent = recipe.tamilName;
      titleWrap.appendChild(tamilEl);
    }

    const badges = document.createElement('div');
    badges.className = 'recipe-badges';

    if (recipe.isUserRecipe) {
      const myBadge = document.createElement('span');
      myBadge.className = 'badge badge-my-recipe';
      myBadge.textContent = 'My recipe';
      badges.appendChild(myBadge);
    }

    const timeBadge = document.createElement('span');
    timeBadge.className = 'badge badge-time';
    timeBadge.textContent = `⏱ ${recipe.time}`;

    const dietBadge = document.createElement('span');
    dietBadge.className = getDietBadgeClass(recipe.diet);
    dietBadge.textContent = recipe.diet;

    const spiceBadge = document.createElement('span');
    spiceBadge.className = getSpiceBadgeClass(recipe.spiceLevel);
    spiceBadge.textContent = formatSpiceLabel(recipe.spiceLevel);

    const mealBadge = document.createElement('span');
    mealBadge.className = 'badge badge-meal';
    mealBadge.textContent = recipe.mealTypes.join(' • ');

    badges.append(timeBadge, dietBadge, spiceBadge, mealBadge);

    if (Array.isArray(recipe.tags)) {
      for (const tag of recipe.tags) {
        const tagEl = document.createElement('span');
        tagEl.className = 'badge badge-tag';
        tagEl.textContent = formatTagLabel(tag);
        badges.appendChild(tagEl);
      }
    }

    if (cookedRecently) {
      const recentBadge = document.createElement('span');
      recentBadge.className = 'badge badge-recent';
      recentBadge.textContent = 'Cooked recently';
      badges.appendChild(recentBadge);
    }

    titleWrap.appendChild(badges);
    top.appendChild(titleWrap);
    card.appendChild(top);

    if (usedSoonItems.length > 0) {
      const callouts = document.createElement('div');
      callouts.className = 'use-soon-callouts';
      const sortedSoon = [...usedSoonItems].sort((a, b) => a.daysLeft - b.daysLeft);
      for (const soon of sortedSoon) {
        const badge = document.createElement('span');
        badge.className = 'badge badge-use-soon';
        badge.textContent = `Uses your ${soon.name} (${soon.label})`;
        callouts.appendChild(badge);
      }
      card.appendChild(callouts);
    }

    const servingsBar = document.createElement('div');
    servingsBar.className = 'servings-bar';

    const servingsLabel = document.createElement('span');
    servingsLabel.className = 'servings-label';
    servingsLabel.textContent = `Servings: ${currentServings}`;

    const servingsPills = document.createElement('div');
    servingsPills.className = 'servings-pills';
    servingsPills.setAttribute('role', 'group');
    servingsPills.setAttribute('aria-label', `Servings for ${recipe.name}`);

    const matchBox = document.createElement('div');
    matchBox.className = 'match-box';

    const matchSummary = document.createElement('div');
    matchSummary.className = 'match-summary';
    const matchText = document.createElement('span');
    matchText.textContent = `${scored.haveCount} of ${recipe.ingredients.length} ingredients ready`;
    const matchPct = document.createElement('span');
    matchPct.textContent = `${percent}% match`;
    matchSummary.append(matchText, matchPct);

    const matchBar = document.createElement('div');
    matchBar.className = 'match-bar';
    matchBar.setAttribute('aria-hidden', 'true');
    const matchFill = document.createElement('div');
    matchFill.className = 'match-bar-fill';
    matchFill.style.width = `${percent}%`;
    matchBar.appendChild(matchFill);

    const matchLines = document.createElement('div');
    matchLines.className = 'match-lines';
    const haveLine = document.createElement('div');
    haveLine.className = 'match-line-have';
    const missingLine = document.createElement('div');
    missingLine.className = 'match-line-missing';
    matchLines.append(haveLine, missingLine);

    matchBox.append(matchSummary, matchBar, matchLines);

    const haveSection = document.createElement('div');
    haveSection.className = 'ing-section';
    const haveHeading = document.createElement('div');
    haveHeading.className = 'ing-heading';
    haveHeading.textContent = 'Ingredients you have';

    const missingSection = document.createElement('div');
    missingSection.className = 'ing-section';
    const missingHeading = document.createElement('div');
    missingHeading.className = 'ing-heading';
    missingHeading.textContent = 'Ingredients missing';

    function renderScaledQuantitiesOnCard(servingsVal) {
      servingsLabel.textContent = `Servings: ${servingsVal}`;
      servingsPills.querySelectorAll('.servings-pill').forEach((p) => {
        p.setAttribute('aria-pressed', Number(p.dataset.servings) === servingsVal ? 'true' : 'false');
      });

      const haveFormatted = have.map((ing) => formatIngredientWithQty(recipe, ing, servingsVal));
      const missingFormatted = missing.map((ing) =>
        formatIngredientWithQty(recipe, ing, servingsVal)
      );

      haveLine.replaceChildren();
      const haveStrong = document.createElement('strong');
      haveStrong.textContent = 'You have: ';
      haveLine.append(
        haveStrong,
        haveFormatted.length ? haveFormatted.join(', ') : 'Pantry staples only'
      );

      missingLine.replaceChildren();
      const missingStrong = document.createElement('strong');
      missingStrong.textContent = 'Missing: ';
      missingLine.append(
        missingStrong,
        missingFormatted.length ? missingFormatted.join(', ') : 'None!'
      );

      haveSection.replaceChildren(
        haveHeading,
        buildIngredientTagList(recipe, have, 'ing-have', 'Only pantry staples selected so far', servingsVal)
      );
      missingSection.replaceChildren(
        missingHeading,
        buildIngredientTagList(recipe, missing, 'ing-missing', 'None — you are ready to cook!', servingsVal)
      );
    }

    for (const sVal of [1, 2, 4, 6]) {
      const sBtn = document.createElement('button');
      sBtn.type = 'button';
      sBtn.className = 'servings-pill';
      sBtn.dataset.servings = String(sVal);
      sBtn.setAttribute('aria-pressed', sVal === currentServings ? 'true' : 'false');
      sBtn.textContent = String(sVal);
      sBtn.addEventListener('click', () => {
        state.dishServings[recipe.id] = sVal;
        saveState();
        renderScaledQuantitiesOnCard(sVal);
      });
      servingsPills.appendChild(sBtn);
    }

    servingsBar.append(servingsLabel, servingsPills);
    renderScaledQuantitiesOnCard(currentServings);

    const stepsWrap = document.createElement('div');
    const stepsHeading = document.createElement('div');
    stepsHeading.className = 'steps-heading';
    stepsHeading.textContent = 'Simple steps';

    const stepsList = document.createElement('ol');
    stepsList.className = 'steps-list';
    for (const stepText of recipe.steps) {
      const li = document.createElement('li');
      li.textContent = stepText;
      stepsList.appendChild(li);
    }
    stepsWrap.append(stepsHeading, stepsList);

    const actions = document.createElement('div');
    actions.className = 'recipe-actions';

    const favBtn = document.createElement('button');
    favBtn.type = 'button';
    favBtn.className = 'btn-fav';
    favBtn.dataset.favId = recipe.id;
    favBtn.setAttribute('aria-pressed', isFav ? 'true' : 'false');
    favBtn.textContent = isFav ? '♥ Favourited' : '♡ Favourite';
    favBtn.addEventListener('click', () => toggleFavourite(recipe.id));

    const cookModeBtn = document.createElement('button');
    cookModeBtn.type = 'button';
    cookModeBtn.className = 'btn-accent btn-small';
    cookModeBtn.textContent = '🍳 Cook mode';
    cookModeBtn.addEventListener('click', () => openCookMode(recipe, getDishServings(recipe.id)));

    const cookedBtn = document.createElement('button');
    cookedBtn.type = 'button';
    cookedBtn.className = 'btn-cooked';
    cookedBtn.textContent = '✓ Cooked this';
    cookedBtn.addEventListener('click', () => handleCookedThis(recipe, cookedBtn, null));

    const planAddBtn = document.createElement('button');
    planAddBtn.type = 'button';
    planAddBtn.className = 'btn-plan-add';
    planAddBtn.textContent = '+ Add to Planner';
    planAddBtn.addEventListener('click', () =>
      openMoveOrAssignDialog({
        quickAddRecipeId: recipe.id,
        servings: getDishServings(recipe.id)
      })
    );

    const hideBtn = document.createElement('button');
    hideBtn.type = 'button';
    hideBtn.className = 'btn-hide';
    hideBtn.textContent = 'Hide this dish';
    hideBtn.setAttribute('aria-label', `Hide ${recipe.name} from suggestions`);
    hideBtn.addEventListener('click', () => hideRecipe(recipe.id));

    actions.append(favBtn, cookModeBtn, cookedBtn, planAddBtn, hideBtn);

    card.append(servingsBar, matchBox, haveSection, missingSection, stepsWrap, actions);
    return card;
  }

  function renderInitialSuggestionsPrompt() {
    recipesResultsEl.replaceChildren();
    suggestionsStatusEl.textContent =
      'Tap your ingredients above and press Suggest Meals or Surprise me.';
    const prompt = document.createElement('div');
    prompt.className = 'empty-state';
    const text = document.createElement('p');
    text.textContent =
      'No pantry items picked yet. Tap ingredients you have at home and press "Suggest Meals" above (or search by recipe name).';
    prompt.appendChild(text);
    recipesResultsEl.appendChild(prompt);
  }

  function resetAllRecipeFilters() {
    state.mealFilter = 'All';
    state.dietFilter = 'All';
    state.timeFilter = 'any';
    state.spiceFilter = 'any';
    state.tagFilter = 'any';
    recipeSearchQuery = '';
    if (recipeSearchInput) recipeSearchInput.value = '';
    saveState();
    renderFilterButtons();
    renderSuggestions();
  }

  function renderSuggestions() {
    hasSuggested = true;
    const { scored, activePantryMap } = getFilteredAndScoredRecipes(false);

    const notRecent = scored.filter((item) => !item.cookedRecently);
    const useRecentFallback = notRecent.length === 0 && scored.length > 0;
    const pool = useRecentFallback ? scored : notRecent;

    const matchedWithIngredients = pool.filter((item) => item.haveCount > 0);
    let results;
    if (activePantryMap.size === 0 || recipeSearchQuery) {
      results = pool.slice(0, MAX_SUGGESTIONS);
    } else if (matchedWithIngredients.length >= MIN_SUGGESTIONS) {
      results = matchedWithIngredients.slice(0, MAX_SUGGESTIONS);
    } else {
      results = pool.slice(0, MAX_SUGGESTIONS);
    }

    recipesResultsEl.replaceChildren();

    if (results.length === 0) {
      suggestionsStatusEl.textContent = 'No dishes match these filters (or all matching dishes are hidden).';
      const emptyBox = document.createElement('div');
      emptyBox.className = 'empty-state';

      const msg = document.createElement('p');
      msg.textContent =
        'No matching recipes found for your current meal, diet, time, spice, tag, or search filters.';

      const resetFiltersBtn = document.createElement('button');
      resetFiltersBtn.type = 'button';
      resetFiltersBtn.className = 'btn-secondary btn-small';
      resetFiltersBtn.textContent = 'Reset all filters';
      resetFiltersBtn.addEventListener('click', resetAllRecipeFilters);

      emptyBox.append(msg, resetFiltersBtn);
      recipesResultsEl.appendChild(emptyBox);
      return;
    }

    const filterParts = [
      state.mealFilter === 'All' ? 'all meals' : state.mealFilter,
      state.dietFilter === 'All' ? 'all diets' : state.dietFilter
    ];
    if (state.timeFilter === 'under15') filterParts.push('under 15 min');
    if (state.timeFilter === 'under30') filterParts.push('under 30 min');
    if (state.spiceFilter !== 'any') filterParts.push(state.spiceFilter);
    if (state.tagFilter !== 'any') filterParts.push(formatTagLabel(state.tagFilter));
    if (recipeSearchQuery) filterParts.push(`search "${cleanText(recipeSearchQuery)}"`);

    const recentNote = useRecentFallback
      ? ' All matching dishes were cooked in the last 3 days — shown with "Cooked recently".'
      : '';

    if (activePantryMap.size === 0) {
      suggestionsStatusEl.textContent = `Showing ${results.length} dishes (${filterParts.join(', ')}).${recentNote}`;
    } else {
      const usesSoonCount = results.filter((r) => r.usedSoonItems.length > 0).length;
      const soonNote = usesSoonCount > 0 ? ' (prioritizing "Use soon" items)' : '';
      suggestionsStatusEl.textContent = `Showing ${results.length} dishes (${filterParts.join(', ')}) ranked by your ${activePantryMap.size} active pantry item${activePantryMap.size === 1 ? '' : 's'}${soonNote}.${recentNote}`;
    }

    for (const item of results) {
      recipesResultsEl.appendChild(createRecipeCard(item));
    }
  }

  function handleSurpriseMe() {
    hasSuggested = true;
    const { scored } = getFilteredAndScoredRecipes(false);
    const goodMatches = scored.filter((item) => item.ratio >= SURPRISE_MIN_RATIO);

    const notRecentGood = goodMatches.filter((item) => !item.cookedRecently);
    const pool = notRecentGood.length > 0 ? notRecentGood : goodMatches;

    recipesResultsEl.replaceChildren();

    if (pool.length === 0) {
      suggestionsStatusEl.textContent =
        'No dishes reached a 60% ingredient match with your current filters.';
      const emptyBox = document.createElement('div');
      emptyBox.className = 'empty-state';

      const msg = document.createElement('p');
      msg.textContent =
        'Surprise me looks for dishes with at least 60% of ingredients ready. Add a few more ingredients or view your top partial matches.';

      const showPartialBtn = document.createElement('button');
      showPartialBtn.type = 'button';
      showPartialBtn.className = 'btn-secondary btn-small';
      showPartialBtn.textContent = 'Show best matches instead';
      showPartialBtn.addEventListener('click', renderSuggestions);

      emptyBox.append(msg, showPartialBtn);
      recipesResultsEl.appendChild(emptyBox);
      suggestionsStatusEl.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      return;
    }

    const pick = pool[Math.floor(Math.random() * pool.length)];
    const recentSuffix = pick.cookedRecently ? ' (cooked recently)' : '';
    suggestionsStatusEl.textContent = `🎲 Surprise pick: "${pick.recipe.name}" — ${pick.percent}% match${recentSuffix}!`;
    recipesResultsEl.appendChild(createRecipeCard(pick));
    suggestionsStatusEl.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }

  // =========================================================================
  // STAGE 5B: MY RECIPES (ADD / EDIT / DELETE)
  // =========================================================================

  function createIngredientFormRow(nameVal, amtVal, unitVal) {
    const row = document.createElement('div');
    row.className = 'ur-ing-row';

    const nameInput = document.createElement('input');
    nameInput.type = 'text';
    nameInput.className = 'ur-ing-name';
    nameInput.setAttribute('list', 'known-ingredients-datalist');
    nameInput.placeholder = 'Ingredient (e.g. Tomato)';
    nameInput.maxLength = 40;
    nameInput.value = nameVal || '';

    const amtInput = document.createElement('input');
    amtInput.type = 'number';
    amtInput.className = 'ur-ing-amt';
    amtInput.step = '0.25';
    amtInput.min = '0.25';
    amtInput.placeholder = 'Qty';
    amtInput.value = amtVal !== undefined && amtVal !== '' ? String(amtVal) : '1';

    const unitSelect = document.createElement('select');
    unitSelect.className = 'ur-ing-unit';
    for (const u of INGREDIENT_UNITS) {
      const opt = document.createElement('option');
      opt.value = u;
      opt.textContent = u || '(whole)';
      if (u === (unitVal || '')) opt.selected = true;
      unitSelect.appendChild(opt);
    }

    const rmBtn = document.createElement('button');
    rmBtn.type = 'button';
    rmBtn.className = 'btn-secondary btn-small';
    rmBtn.setAttribute('aria-label', 'Remove ingredient row');
    rmBtn.textContent = '×';
    rmBtn.addEventListener('click', () => {
      if (urIngredientsRows.children.length > 1) {
        row.remove();
      } else {
        nameInput.value = '';
        amtInput.value = '1';
      }
    });

    row.append(nameInput, amtInput, unitSelect, rmBtn);
    return row;
  }

  function createStepFormRow(stepText) {
    const row = document.createElement('div');
    row.className = 'ur-step-row';

    const ta = document.createElement('textarea');
    ta.className = 'ur-step-text';
    ta.rows = 2;
    ta.maxLength = 280;
    ta.placeholder = 'Describe step (include time like "simmer for 10 minutes" for Cook Mode timer)';
    ta.value = stepText || '';

    const rmBtn = document.createElement('button');
    rmBtn.type = 'button';
    rmBtn.className = 'btn-secondary btn-small';
    rmBtn.setAttribute('aria-label', 'Remove step row');
    rmBtn.textContent = '×';
    rmBtn.addEventListener('click', () => {
      if (urStepsRows.children.length > 1) {
        row.remove();
      } else {
        ta.value = '';
      }
    });

    row.append(ta, rmBtn);
    return row;
  }

  function resetUserRecipeForm() {
    editingUserRecipeId = null;
    if (addRecipeHeading) addRecipeHeading.textContent = 'Add My Own Recipe';
    if (urSubmitBtn) urSubmitBtn.textContent = 'Save Recipe';
    if (urCancelEditBtn) urCancelEditBtn.hidden = true;
    if (urNameInput) urNameInput.value = '';
    if (urTamilInput) urTamilInput.value = '';
    if (urEmojiInput) urEmojiInput.value = '🍲';
    if (urDietSelect) urDietSelect.value = 'Veg';
    if (urSpiceSelect) urSpiceSelect.value = 'medium';
    if (urTimeInput) urTimeInput.value = '20';
    if (urServingsSelect) urServingsSelect.value = '2';

    if (urMealChecks) {
      urMealChecks.querySelectorAll('input[type="checkbox"]').forEach((cb) => {
        cb.checked = cb.value === 'Lunch';
      });
    }
    if (urTagChecks) {
      urTagChecks.querySelectorAll('input[type="checkbox"]').forEach((cb) => {
        cb.checked = false;
      });
    }

    if (urIngredientsRows) {
      urIngredientsRows.replaceChildren(
        createIngredientFormRow('', '1', ''),
        createIngredientFormRow('', '1', '')
      );
    }
    if (urStepsRows) {
      urStepsRows.replaceChildren(createStepFormRow(''), createStepFormRow(''));
    }
  }

  function startEditUserRecipe(recipe) {
    editingUserRecipeId = recipe.id;
    if (addRecipeHeading) addRecipeHeading.textContent = `Edit "${recipe.name}"`;
    if (urSubmitBtn) urSubmitBtn.textContent = 'Update Recipe';
    if (urCancelEditBtn) urCancelEditBtn.hidden = false;

    urNameInput.value = recipe.name;
    urTamilInput.value = recipe.tamilName || '';
    urEmojiInput.value = recipe.emoji || '🍲';
    urDietSelect.value = recipe.diet;
    urSpiceSelect.value = recipe.spiceLevel;
    urTimeInput.value = String(recipe.timeMinutes || 20);
    urServingsSelect.value = String(recipe.defaultServings || 2);

    if (urMealChecks) {
      urMealChecks.querySelectorAll('input[type="checkbox"]').forEach((cb) => {
        cb.checked = recipe.mealTypes.includes(cb.value);
      });
    }
    if (urTagChecks) {
      urTagChecks.querySelectorAll('input[type="checkbox"]').forEach((cb) => {
        cb.checked = Array.isArray(recipe.tags) && recipe.tags.includes(cb.value);
      });
    }

    urIngredientsRows.replaceChildren();
    for (const ing of recipe.ingredients) {
      const q = recipe.ingredientQuantities && recipe.ingredientQuantities[ing];
      urIngredientsRows.appendChild(
        createIngredientFormRow(ing, q ? q.amount : 1, q ? q.unit : '')
      );
    }

    urStepsRows.replaceChildren();
    for (const st of recipe.steps) {
      urStepsRows.appendChild(createStepFormRow(st));
    }

    setUserRecipeFeedback(`Editing "${recipe.name}".`, false);
    switchScreen('my-recipes');
    if (addRecipeHeading) addRecipeHeading.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }

  function deleteUserRecipe(recipeId) {
    const recipe = getRecipeById(recipeId);
    state.userRecipes = state.userRecipes.filter((r) => r.id !== recipeId);
    state.favourites = state.favourites.filter((id) => id !== recipeId);
    state.hiddenRecipes = state.hiddenRecipes.filter((id) => id !== recipeId);
    delete state.customPhotos[recipeId];
    delete state.dishServings[recipeId];

    // Remove from all planner slots cleanly
    for (const [dateKey, dayObj] of Object.entries(state.weeklyPlan)) {
      for (const slotName of PLANNER_SLOTS) {
        if (dayObj[slotName] && dayObj[slotName].recipeId === recipeId) {
          delete dayObj[slotName];
        }
      }
      if (Object.keys(dayObj).length === 0) {
        delete state.weeklyPlan[dateKey];
      }
    }

    if (editingUserRecipeId === recipeId) {
      resetUserRecipeForm();
    }

    saveState();
    renderAll();
    if (recipe) {
      setUserRecipeFeedback(`Deleted "${recipe.name}" from My Recipes, Planner, and Favourites.`, false);
    }
  }

  function handleSaveUserRecipe(event) {
    event.preventDefault();
    const name = cleanText(urNameInput.value);
    if (!name) {
      setUserRecipeFeedback('Recipe name is required.', true);
      urNameInput.focus();
      return;
    }

    const dup = getAllRecipes().find(
      (r) => cleanKey(r.name) === cleanKey(name) && r.id !== editingUserRecipeId
    );
    if (dup) {
      setUserRecipeFeedback(`A recipe named "${dup.name}" already exists.`, true);
      urNameInput.focus();
      return;
    }

    const mealTypes = [];
    if (urMealChecks) {
      urMealChecks.querySelectorAll('input[type="checkbox"]').forEach((cb) => {
        if (cb.checked) mealTypes.push(cb.value);
      });
    }
    if (mealTypes.length === 0) {
      setUserRecipeFeedback('Select at least one meal type (Breakfast, Lunch, Snack, or Dinner).', true);
      return;
    }

    const ingredients = [];
    const ingredientQuantities = {};
    let badAmt = false;
    urIngredientsRows.querySelectorAll('.ur-ing-row').forEach((row) => {
      const nInput = row.querySelector('.ur-ing-name');
      const aInput = row.querySelector('.ur-ing-amt');
      const uSelect = row.querySelector('.ur-ing-unit');
      const rawName = cleanText(nInput ? nInput.value : '');
      if (!rawName) return;

      const amtRaw = Number(aInput ? aInput.value : '1');
      if (!Number.isFinite(amtRaw) || amtRaw <= 0) {
        badAmt = true;
        return;
      }
      const displayIng = resolveDisplayName(rawName);
      if (!ingredients.includes(displayIng)) {
        ingredients.push(displayIng);
        ingredientQuantities[displayIng] = {
          amount: amtRaw,
          unit: uSelect ? uSelect.value : ''
        };
      }
    });

    if (badAmt) {
      setUserRecipeFeedback('Ingredient amounts must be greater than 0.', true);
      return;
    }
    if (ingredients.length === 0) {
      setUserRecipeFeedback('Add at least one ingredient.', true);
      return;
    }

    const steps = [];
    urStepsRows.querySelectorAll('.ur-step-text').forEach((ta) => {
      const txt = cleanText(ta.value);
      if (txt) steps.push(txt);
    });
    if (steps.length === 0) {
      setUserRecipeFeedback('Add at least one cooking step.', true);
      return;
    }

    const tags = [];
    if (urTagChecks) {
      urTagChecks.querySelectorAll('input[type="checkbox"]').forEach((cb) => {
        if (cb.checked && VALID_TAGS.has(cb.value)) tags.push(cb.value);
      });
    }

    const diet = VALID_RECIPE_DIETS.has(urDietSelect.value) ? urDietSelect.value : 'Veg';
    const spiceLevel = VALID_RECIPE_SPICES.has(urSpiceSelect.value) ? urSpiceSelect.value : 'medium';
    const timeNum = Math.max(1, Math.min(300, Math.round(Number(urTimeInput.value) || 20)));
    const defaultServings = VALID_SERVINGS.has(Number(urServingsSelect.value))
      ? Number(urServingsSelect.value)
      : 2;
    const emoji = cleanText(urEmojiInput.value) || '🍲';
    const tamilName = cleanText(urTamilInput.value);

    const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'recipe';
    const recipeObj = {
      id: editingUserRecipeId || `user-${slug}-${Date.now()}`,
      name,
      tamilName,
      emoji,
      theme: getThemeForDiet(diet),
      mealTypes,
      diet,
      spiceLevel,
      time: `${timeNum} mins`,
      timeMinutes: timeNum,
      defaultServings,
      tags,
      ingredients,
      ingredientQuantities,
      steps,
      isUserRecipe: true
    };

    if (editingUserRecipeId) {
      const idx = state.userRecipes.findIndex((r) => r.id === editingUserRecipeId);
      if (idx >= 0) state.userRecipes[idx] = recipeObj;
      else state.userRecipes.unshift(recipeObj);
      setUserRecipeFeedback(`Updated "${recipeObj.name}".`, false);
    } else {
      state.userRecipes.unshift(recipeObj);
      setUserRecipeFeedback(`Saved "${recipeObj.name}"! It now appears in Suggestions, Planner, and Shopping.`, false);
    }

    saveState();
    resetUserRecipeForm();
    renderAll();
  }

  function renderUserRecipesList() {
    if (!userRecipesListEl || !myRecipesCountEl) return;
    myRecipesCountEl.textContent = `${state.userRecipes.length} recipe${state.userRecipes.length === 1 ? '' : 's'}`;
    userRecipesListEl.replaceChildren();

    if (state.userRecipes.length === 0) {
      const empty = document.createElement('p');
      empty.className = 'empty-state';
      empty.textContent = 'No custom recipes yet. Use the form above to add your own family recipes!';
      userRecipesListEl.appendChild(empty);
      return;
    }

    for (const recipe of state.userRecipes) {
      const item = document.createElement('div');
      item.className = 'saved-item';

      const top = document.createElement('div');
      top.className = 'saved-item-top';

      const mainWrap = document.createElement('div');
      mainWrap.className = 'saved-item-main';
      mainWrap.appendChild(createRecipeMedia(recipe, 'thumb'));

      const info = document.createElement('div');
      const title = document.createElement('div');
      title.className = 'saved-item-title';
      title.textContent = recipe.name;

      const meta = document.createElement('div');
      meta.className = 'saved-item-meta';
      meta.textContent = `${recipe.diet} • ${formatSpiceLabel(recipe.spiceLevel)} • ${recipe.time} • ${recipe.mealTypes.join(' / ')}`;
      info.append(title, meta);
      mainWrap.appendChild(info);

      const actions = document.createElement('div');
      actions.className = 'saved-item-actions';

      const cookBtn = document.createElement('button');
      cookBtn.type = 'button';
      cookBtn.className = 'btn-accent btn-small';
      cookBtn.textContent = '🍳 Cook mode';
      cookBtn.addEventListener('click', () => openCookMode(recipe, getDishServings(recipe.id)));

      const planBtn = document.createElement('button');
      planBtn.type = 'button';
      planBtn.className = 'btn-secondary btn-small';
      planBtn.textContent = '+ Plan';
      planBtn.addEventListener('click', () =>
        openMoveOrAssignDialog({
          quickAddRecipeId: recipe.id,
          servings: getDishServings(recipe.id)
        })
      );

      const editBtn = document.createElement('button');
      editBtn.type = 'button';
      editBtn.className = 'btn-secondary btn-small';
      editBtn.textContent = 'Edit';
      editBtn.addEventListener('click', () => startEditUserRecipe(recipe));

      const delBtn = document.createElement('button');
      delBtn.type = 'button';
      delBtn.className = 'btn-danger btn-small';
      delBtn.textContent = 'Delete';
      delBtn.setAttribute('aria-label', `Delete ${recipe.name}`);
      delBtn.addEventListener('click', () => deleteUserRecipe(recipe.id));

      actions.append(cookBtn, planBtn, editBtn, delBtn);
      top.append(mainWrap, actions);
      item.appendChild(top);
      userRecipesListEl.appendChild(item);
    }
  }

  // =========================================================================
  // WEEKLY MEAL PLANNER
  // =========================================================================

  function assignDishToSlot(dateKey, slotName, recipeId, servings) {
    if (!getRecipeById(recipeId)) return;
    if (!state.weeklyPlan[dateKey]) {
      state.weeklyPlan[dateKey] = {};
    }
    state.weeklyPlan[dateKey][slotName] = {
      recipeId,
      servings: VALID_SERVINGS.has(servings) ? servings : 2,
      cooked: false
    };
    saveState();
    renderPlanner();
    renderShoppingList();
  }

  function removeDishFromSlot(dateKey, slotName) {
    if (!state.weeklyPlan[dateKey] || !state.weeklyPlan[dateKey][slotName]) return;
    delete state.weeklyPlan[dateKey][slotName];
    if (Object.keys(state.weeklyPlan[dateKey]).length === 0) {
      delete state.weeklyPlan[dateKey];
    }
    saveState();
    renderPlanner();
    renderShoppingList();
  }

  function updateSlotServings(dateKey, slotName, nextServings) {
    const slotObj = state.weeklyPlan[dateKey] && state.weeklyPlan[dateKey][slotName];
    if (!slotObj || !VALID_SERVINGS.has(nextServings)) return;
    slotObj.servings = nextServings;
    saveState();
    renderShoppingList();
  }

  function openSlotPicker(dateKey, slotName, dayLabel) {
    if (!pickerDialog) return;
    pickerTargetSlot = { dateKey, slotName };
    pickerSource = 'suggestions';
    pickerSearchQuery = '';
    if (pickerSearchInput) pickerSearchInput.value = '';
    if (pickerServingsSelect) pickerServingsSelect.value = '2';
    if (pickerSubtitleEl) {
      pickerSubtitleEl.textContent = `${slotName} for ${dayLabel}`;
    }
    renderPickerDishList();
    if (typeof pickerDialog.showModal === 'function') {
      pickerDialog.showModal();
    }
  }

  function renderPickerDishList() {
    if (!pickerDishListEl) return;

    if (pickerSourceTabs) {
      pickerSourceTabs.querySelectorAll('[data-picker-source]').forEach((btn) => {
        btn.setAttribute(
          'aria-pressed',
          btn.dataset.pickerSource === pickerSource ? 'true' : 'false'
        );
      });
    }

    const { scored } = getFilteredAndScoredRecipes(true);
    const scoredById = new Map(scored.map((s) => [s.recipe.id, s]));
    const slotMeal = pickerTargetSlot ? pickerTargetSlot.slotName : null;

    let list = [];
    if (pickerSource === 'favourites') {
      list = state.favourites
        .map((id) => getRecipeById(id))
        .filter(Boolean)
        .map((r) => scoredById.get(r.id) || scoreRecipe(r, getActivePantryMap(), new Set()));
    } else if (pickerSource === 'suggestions') {
      list = scored.filter((item) => !slotMeal || item.recipe.mealTypes.includes(slotMeal));
      if (list.length === 0) list = scored;
    } else {
      list = getAllRecipes().map(
        (r) => scoredById.get(r.id) || scoreRecipe(r, getActivePantryMap(), new Set())
      );
    }

    const q = cleanKey(pickerSearchQuery);
    if (q) {
      list = list.filter((item) => recipeMatchesTextQuery(item.recipe, q));
    }

    pickerDishListEl.replaceChildren();
    if (list.length === 0) {
      const empty = document.createElement('p');
      empty.className = 'empty-state';
      empty.textContent = 'No dishes found. Try switching tabs or clearing your search.';
      pickerDishListEl.appendChild(empty);
      return;
    }

    for (const item of list.slice(0, 25)) {
      const row = document.createElement('div');
      row.className = 'picker-dish-row';

      const main = document.createElement('div');
      main.className = 'saved-item-main';
      main.appendChild(createRecipeMedia(item.recipe, 'thumb'));

      const info = document.createElement('div');
      const name = document.createElement('div');
      name.className = 'saved-item-title';
      name.textContent = item.recipe.isUserRecipe
        ? `${item.recipe.name} (My recipe)`
        : item.recipe.name;

      const meta = document.createElement('div');
      meta.className = 'saved-item-meta';
      meta.textContent = `${item.percent}% match • ${item.recipe.diet} • ${item.recipe.time}`;
      info.append(name, meta);
      main.appendChild(info);

      const pickBtn = document.createElement('button');
      pickBtn.type = 'button';
      pickBtn.className = 'btn-primary btn-small';
      pickBtn.textContent = 'Assign';
      pickBtn.addEventListener('click', () => {
        if (!pickerTargetSlot) return;
        const serv = pickerServingsSelect ? Number(pickerServingsSelect.value) : 2;
        assignDishToSlot(pickerTargetSlot.dateKey, pickerTargetSlot.slotName, item.recipe.id, serv);
        pickerDialog.close();
      });

      row.append(main, pickBtn);
      pickerDishListEl.appendChild(row);
    }
  }

  function openMoveOrAssignDialog(opts) {
    if (!moveSlotDialog || !moveDaySelect || !moveMealSelect) return;
    moveSourceSlot = opts;
    const days = getNext7Days();
    moveDaySelect.replaceChildren();
    for (const d of days) {
      const opt = document.createElement('option');
      opt.value = d.dateKey;
      opt.textContent = d.label;
      moveDaySelect.appendChild(opt);
    }

    if (opts.dateKey) moveDaySelect.value = opts.dateKey;
    if (opts.slotName) moveMealSelect.value = opts.slotName;

    const recipe = getRecipeById(opts.recipeId || opts.quickAddRecipeId);
    if (moveDialogTitleEl) {
      moveDialogTitleEl.textContent = opts.quickAddRecipeId ? 'Add Dish to Planner' : 'Move Planned Dish';
    }
    if (moveDialogDescEl && recipe) {
      moveDialogDescEl.textContent = `Choose which day and meal slot for "${recipe.name}":`;
    }

    if (typeof moveSlotDialog.showModal === 'function') {
      moveSlotDialog.showModal();
    }
  }

  function handleAutoPlanWeek() {
    const days = getNext7Days();
    const { scored } = getFilteredAndScoredRecipes(true);

    if (scored.length === 0) {
      setPlannerFeedback(
        'No recipes match your current Diet filter / Unhide settings. Adjust filters or unhide dishes first.',
        true
      );
      return;
    }

    let filledCount = 0;
    let lastPickedId = null;

    for (const day of days) {
      const dayPlan = state.weeklyPlan[day.dateKey] || {};
      const usedToday = new Set(
        Object.values(dayPlan)
          .map((s) => s && s.recipeId)
          .filter(Boolean)
      );

      for (const slotName of PLANNER_SLOTS) {
        const existing = dayPlan[slotName];
        if (existing) {
          lastPickedId = existing.recipeId;
          continue;
        }

        let candidates = scored.filter((item) => item.recipe.mealTypes.includes(slotName));
        if (candidates.length === 0) candidates = scored;

        const nonConsecutive = candidates.filter((c) => c.recipe.id !== lastPickedId);
        const poolAfterConsecutive = nonConsecutive.length > 0 ? nonConsecutive : candidates;
        const freshToday = poolAfterConsecutive.filter((c) => !usedToday.has(c.recipe.id));
        const finalPool = freshToday.length > 0 ? freshToday : poolAfterConsecutive;

        const topSlice = finalPool.slice(0, Math.min(8, finalPool.length));
        const chosen = topSlice[filledCount % topSlice.length];

        if (!state.weeklyPlan[day.dateKey]) {
          state.weeklyPlan[day.dateKey] = {};
        }
        state.weeklyPlan[day.dateKey][slotName] = {
          recipeId: chosen.recipe.id,
          servings: getDishServings(chosen.recipe.id),
          cooked: false
        };
        lastPickedId = chosen.recipe.id;
        usedToday.add(chosen.recipe.id);
        filledCount += 1;
      }
    }

    saveState();
    renderPlanner();
    renderShoppingList();

    if (filledCount === 0) {
      setPlannerFeedback('All 28 slots for the next 7 days are already planned!', false);
    } else {
      const dietNote = state.dietFilter === 'All' ? 'all diets' : `${state.dietFilter} diet`;
      setPlannerFeedback(
        `Planned ${filledCount} empty meal slot${filledCount === 1 ? '' : 's'} (${dietNote}) without repeating dishes back-to-back. Edit any slot anytime!`,
        false
      );
    }
  }

  function renderPlanner() {
    if (!plannerGridEl) return;
    const days = getNext7Days();
    plannerGridEl.replaceChildren();

    let totalPlanned = 0;

    for (const day of days) {
      const dayObj = state.weeklyPlan[day.dateKey] || {};
      const dayCard = document.createElement('article');
      dayCard.className = day.isToday ? 'day-card is-today' : 'day-card';

      const header = document.createElement('div');
      header.className = 'day-card-header';

      const title = document.createElement('h3');
      title.className = 'day-title';
      title.textContent = day.label;
      header.appendChild(title);

      if (day.isToday) {
        const todayBadge = document.createElement('span');
        todayBadge.className = 'badge day-today-badge';
        todayBadge.textContent = 'Today';
        header.appendChild(todayBadge);
      }

      const slotsGrid = document.createElement('div');
      slotsGrid.className = 'slots-grid';

      for (const slotName of PLANNER_SLOTS) {
        const slotData = dayObj[slotName];
        const slotEl = document.createElement('div');
        slotEl.className = 'meal-slot';

        const slotHeader = document.createElement('div');
        slotHeader.className = 'slot-header';

        const slotTitle = document.createElement('span');
        slotTitle.className = 'slot-name';
        slotTitle.textContent = slotName;
        slotHeader.appendChild(slotTitle);

        if (slotData && slotData.cooked) {
          const cookedTag = document.createElement('span');
          cookedTag.className = 'badge badge-diet-veg';
          cookedTag.textContent = '✓ Cooked';
          slotHeader.appendChild(cookedTag);
        }

        slotEl.appendChild(slotHeader);

        const recipe = slotData ? getRecipeById(slotData.recipeId) : null;
        if (!recipe) {
          const addBtn = document.createElement('button');
          addBtn.type = 'button';
          addBtn.className = 'btn-slot-add';
          addBtn.textContent = `+ Assign ${slotName}`;
          addBtn.addEventListener('click', () =>
            openSlotPicker(day.dateKey, slotName, day.label)
          );
          slotEl.appendChild(addBtn);
        } else {
          totalPlanned += 1;

          const dishRow = document.createElement('div');
          dishRow.className = 'slot-dish-row';
          dishRow.appendChild(createRecipeMedia(recipe, 'thumb'));

          const info = document.createElement('div');
          const dishTitle = document.createElement('div');
          dishTitle.className = 'slot-dish-title';
          dishTitle.textContent = recipe.name;

          const meta = document.createElement('div');
          meta.className = 'saved-item-meta';
          meta.textContent = `${recipe.diet} • ${recipe.time}`;
          info.append(dishTitle, meta);
          dishRow.appendChild(info);

          const controls = document.createElement('div');
          controls.className = 'slot-controls';

          const servSelect = document.createElement('select');
          servSelect.className = 'slot-servings-select';
          servSelect.setAttribute('aria-label', `Servings for ${recipe.name} on ${day.shortLabel} ${slotName}`);
          for (const sVal of [1, 2, 4, 6]) {
            const opt = document.createElement('option');
            opt.value = String(sVal);
            opt.textContent = `${sVal} serv`;
            if (sVal === slotData.servings) opt.selected = true;
            servSelect.appendChild(opt);
          }
          servSelect.addEventListener('change', () => {
            updateSlotServings(day.dateKey, slotName, Number(servSelect.value));
          });

          const cookBtn = document.createElement('button');
          cookBtn.type = 'button';
          cookBtn.className = 'btn-accent btn-small';
          cookBtn.textContent = '🍳 Cook';
          cookBtn.addEventListener('click', () => openCookMode(recipe, slotData.servings));

          const cookedBtn = document.createElement('button');
          cookedBtn.type = 'button';
          cookedBtn.className = 'btn-cooked btn-small';
          cookedBtn.textContent = slotData.cooked ? '✓ Cooked again' : '✓ Mark as cooked';
          cookedBtn.addEventListener('click', () =>
            handleCookedThis(recipe, cookedBtn, { dateKey: day.dateKey, slotName })
          );

          const moveBtn = document.createElement('button');
          moveBtn.type = 'button';
          moveBtn.className = 'btn-secondary btn-small';
          moveBtn.textContent = 'Move';
          moveBtn.addEventListener('click', () =>
            openMoveOrAssignDialog({
              dateKey: day.dateKey,
              slotName,
              recipeId: recipe.id,
              servings: slotData.servings
            })
          );

          const removeBtn = document.createElement('button');
          removeBtn.type = 'button';
          removeBtn.className = 'btn-secondary btn-small';
          removeBtn.setAttribute('aria-label', `Remove ${recipe.name} from ${day.shortLabel} ${slotName}`);
          removeBtn.textContent = 'Remove';
          removeBtn.addEventListener('click', () => removeDishFromSlot(day.dateKey, slotName));

          controls.append(servSelect, cookBtn, cookedBtn, moveBtn, removeBtn);
          slotEl.append(dishRow, controls);
        }

        slotsGrid.appendChild(slotEl);
      }

      dayCard.append(header, slotsGrid);
      plannerGridEl.appendChild(dayCard);
    }

    if (clearPlanBtn) {
      clearPlanBtn.disabled = totalPlanned === 0;
    }
  }

  // =========================================================================
  // SMART SHOPPING LIST
  // =========================================================================

  function buildCombinedShoppingItems() {
    const days = getNext7Days();
    const activePantryMap = getActivePantryMap();
    const removedSet = new Set(state.shoppingRemoved);
    const autoMap = new Map();

    for (const day of days) {
      const dayPlan = state.weeklyPlan[day.dateKey];
      if (!dayPlan) continue;

      for (const slotName of PLANNER_SLOTS) {
        const slot = dayPlan[slotName];
        if (!slot || slot.cooked) continue;
        const recipe = getRecipeById(slot.recipeId);
        if (!recipe) continue;

        for (const ing of recipe.ingredients) {
          const norm = normalizeIngredient(ing);
          if (stapleSet.has(norm)) continue;
          if (activePantryMap.has(norm)) continue;
          if (removedSet.has(norm)) continue;

          let entry = autoMap.get(norm);
          if (!entry) {
            entry = {
              key: `auto:${norm}`,
              norm,
              name: resolveDisplayName(ing),
              category: getIngredientCategory(norm),
              isManual: false,
              unitTotals: new Map(),
              dishes: new Set()
            };
            autoMap.set(norm, entry);
          }

          entry.dishes.add(`${recipe.name} (${slot.servings})`);
          const scaled = getScaledIngredientSpec(recipe, ing, slot.servings);
          if (scaled) {
            const unitKey = scaled.unit || '';
            entry.unitTotals.set(
              unitKey,
              (entry.unitTotals.get(unitKey) || 0) + scaled.amount
            );
          }
        }
      }
    }

    const combined = [];
    for (const entry of autoMap.values()) {
      const qtyParts = [];
      for (const [unit, totalAmt] of entry.unitTotals.entries()) {
        const rounded = roundScaledAmount(totalAmt, unit, entry.name);
        const unitLabel = formatUnitLabel(rounded, unit);
        qtyParts.push(unitLabel ? `${formatNumberClean(rounded)} ${unitLabel}` : formatNumberClean(rounded));
      }

      combined.push({
        key: entry.key,
        norm: entry.norm,
        name: entry.name,
        quantityText: qtyParts.join(' + '),
        category: entry.category,
        dishes: [...entry.dishes],
        isManual: false,
        checked: Boolean(state.shoppingChecked[entry.key])
      });
    }

    for (const manual of state.shoppingManual) {
      const key = `manual:${manual.id}`;
      combined.push({
        key,
        manualId: manual.id,
        norm: normalizeIngredient(manual.name),
        name: manual.name,
        quantityText: manual.quantity || '',
        category: manual.category || 'Others',
        dishes: [],
        isManual: true,
        checked: Boolean(state.shoppingChecked[key])
      });
    }

    return combined;
  }

  function openBoughtToPantryDialog(item) {
    if (!boughtPantryDialog || !boughtDialogDescEl) return;
    pendingBoughtItem = item;
    boughtDialogDescEl.textContent = `Add "${item.name}" to your pantry now?`;
    if (boughtQtyInput) boughtQtyInput.value = item.quantityText || '';
    if (boughtExpiryInput) boughtExpiryInput.value = '';
    if (typeof boughtPantryDialog.showModal === 'function') {
      boughtPantryDialog.showModal();
    }
  }

  function renderShoppingList() {
    if (!shoppingGroupsEl) return;
    const items = buildCombinedShoppingItems();
    const unboughtCount = items.filter((i) => !i.checked).length;

    updateNavBadges(unboughtCount);
    if (shoppingCountEl) {
      shoppingCountEl.textContent = `${unboughtCount} to buy`;
    }
    if (clearBoughtBtn) {
      clearBoughtBtn.disabled = items.every((i) => !i.checked);
    }

    shoppingGroupsEl.replaceChildren();

    if (items.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'empty-state';
      const msg = document.createElement('p');
      msg.textContent =
        'Your shopping list is empty! Plan meals in the Planner tab (or add items manually above) and missing ingredients will appear here automatically.';
      const goPlanBtn = document.createElement('button');
      goPlanBtn.type = 'button';
      goPlanBtn.className = 'btn-secondary btn-small';
      goPlanBtn.textContent = 'Go to Planner';
      goPlanBtn.addEventListener('click', () => switchScreen('planner'));
      empty.append(msg, goPlanBtn);
      shoppingGroupsEl.appendChild(empty);
      return;
    }

    const activePantryMap = getActivePantryMap();

    for (const cat of SHOPPING_CATEGORIES) {
      const catItems = items
        .filter((item) => item.category === cat)
        .sort((a, b) => {
          if (a.checked !== b.checked) return a.checked ? 1 : -1;
          return a.name.localeCompare(b.name);
        });

      if (catItems.length === 0) continue;

      const section = document.createElement('section');
      section.className = 'shopping-section';

      const secHeader = document.createElement('div');
      secHeader.className = 'shopping-section-header';

      const secTitle = document.createElement('h3');
      secTitle.className = 'group-title';
      secTitle.textContent = cat;

      const secCount = document.createElement('span');
      secCount.className = 'count-pill';
      secCount.textContent = `${catItems.length}`;
      secHeader.append(secTitle, secCount);

      const listEl = document.createElement('div');
      listEl.className = 'shopping-items';

      for (const item of catItems) {
        const row = document.createElement('div');
        row.className = item.checked ? 'shopping-row is-checked' : 'shopping-row';

        const checkLabel = document.createElement('label');
        checkLabel.className = 'shopping-check-label';

        const cb = document.createElement('input');
        cb.type = 'checkbox';
        cb.checked = item.checked;
        cb.addEventListener('change', () => {
          if (cb.checked) {
            state.shoppingChecked[item.key] = true;
          } else {
            delete state.shoppingChecked[item.key];
          }
          saveState();
          renderShoppingList();

          if (cb.checked && !activePantryMap.has(item.norm)) {
            openBoughtToPantryDialog(item);
          }
        });

        const textWrap = document.createElement('div');
        const nameLine = document.createElement('div');
        nameLine.className = 'shopping-item-name';
        nameLine.textContent = item.quantityText ? `${item.name} — ${item.quantityText}` : item.name;
        textWrap.appendChild(nameLine);

        const metaLine = document.createElement('div');
        metaLine.className = 'shopping-meta';
        if (item.dishes.length > 0) {
          metaLine.textContent = `Needed for: ${item.dishes.join(', ')}`;
        } else {
          metaLine.textContent = 'Added manually';
        }
        textWrap.appendChild(metaLine);

        checkLabel.append(cb, textWrap);

        const rowActions = document.createElement('div');
        rowActions.className = 'shopping-row-actions';

        if (!activePantryMap.has(item.norm)) {
          const toPantryBtn = document.createElement('button');
          toPantryBtn.type = 'button';
          toPantryBtn.className = 'btn-cooked btn-small';
          toPantryBtn.textContent = '+ Pantry';
          toPantryBtn.setAttribute('aria-label', `Add ${item.name} to pantry`);
          toPantryBtn.addEventListener('click', () => openBoughtToPantryDialog(item));
          rowActions.appendChild(toPantryBtn);
        }

        const delBtn = document.createElement('button');
        delBtn.type = 'button';
        delBtn.className = 'btn-secondary btn-small';
        delBtn.setAttribute('aria-label', `Delete ${item.name} from shopping list`);
        delBtn.textContent = 'Delete';
        delBtn.addEventListener('click', () => {
          if (item.isManual) {
            state.shoppingManual = state.shoppingManual.filter((m) => m.id !== item.manualId);
          } else if (!state.shoppingRemoved.includes(item.norm)) {
            state.shoppingRemoved.push(item.norm);
          }
          delete state.shoppingChecked[item.key];
          saveState();
          renderShoppingList();
        });

        rowActions.appendChild(delBtn);
        row.append(checkLabel, rowActions);
        listEl.appendChild(row);
      }

      section.append(secHeader, listEl);
      shoppingGroupsEl.appendChild(section);
    }
  }

  function handleAddManualShoppingItem(event) {
    event.preventDefault();
    const cleanedName = cleanText(manualShoppingInput.value);
    if (!cleanedName) {
      setShoppingFeedback('Enter an item name first.', true);
      manualShoppingInput.focus();
      return;
    }

    const qty = manualShoppingQty ? cleanText(manualShoppingQty.value).slice(0, 25) : '';
    const cat =
      manualShoppingCategory && SHOPPING_CATEGORIES.includes(manualShoppingCategory.value)
        ? manualShoppingCategory.value
        : getIngredientCategory(cleanedName);

    const displayName = resolveDisplayName(cleanedName);
    const norm = normalizeIngredient(displayName);

    state.shoppingRemoved = state.shoppingRemoved.filter((k) => k !== norm);

    state.shoppingManual.unshift({
      id: `m-${Date.now()}`,
      name: displayName,
      quantity: qty,
      category: cat
    });

    saveState();
    renderShoppingList();
    setShoppingFeedback(`Added "${displayName}" to ${cat}.`, false);
    manualShoppingInput.value = '';
    if (manualShoppingQty) manualShoppingQty.value = '';
  }

  function formatShoppingPlainText() {
    const items = buildCombinedShoppingItems().filter((i) => !i.checked);
    if (items.length === 0) return '';

    const lines = ['*KitchenMate Shopping List*', ''];
    for (const cat of SHOPPING_CATEGORIES) {
      const catItems = items.filter((i) => i.category === cat);
      if (catItems.length === 0) continue;
      lines.push(`*${cat}*`);
      for (const item of catItems) {
        const qty = item.quantityText ? ` (${item.quantityText})` : '';
        lines.push(`- ${item.name}${qty}`);
      }
      lines.push('');
    }
    return lines.join('\n').trim();
  }

  async function handleCopyShoppingList() {
    const text = formatShoppingPlainText();
    if (!text) {
      setShoppingFeedback('No unticked shopping items to copy.', true);
      return;
    }

    try {
      if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
        await navigator.clipboard.writeText(text);
        setShoppingFeedback('Shopping list copied — paste it into WhatsApp!', false);
        return;
      }
    } catch {
      // Fallback below
    }

    try {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.setAttribute('readonly', '');
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      ta.remove();
      setShoppingFeedback('Shopping list copied — paste it into WhatsApp!', false);
    } catch {
      setShoppingFeedback('Could not copy automatically. Try Print instead.', true);
    }
  }

  function renderFavourites() {
    favouritesCountEl.textContent = `${state.favourites.length} saved`;
    favouritesListEl.replaceChildren();

    if (state.favourites.length === 0) {
      const empty = document.createElement('p');
      empty.className = 'empty-state';
      empty.textContent = 'No favourites saved yet. Tap "♡ Favourite" on any suggested dish.';
      favouritesListEl.appendChild(empty);
      return;
    }

    for (const id of state.favourites) {
      const recipe = getRecipeById(id);
      if (!recipe) continue;

      const item = document.createElement('div');
      item.className = 'saved-item';

      const top = document.createElement('div');
      top.className = 'saved-item-top';

      const mainWrap = document.createElement('div');
      mainWrap.className = 'saved-item-main';
      mainWrap.appendChild(createRecipeMedia(recipe, 'thumb'));

      const info = document.createElement('div');
      const title = document.createElement('div');
      title.className = 'saved-item-title';
      title.textContent = recipe.name;

      const meta = document.createElement('div');
      meta.className = 'saved-item-meta';
      meta.textContent = `${recipe.diet} • ${formatSpiceLabel(recipe.spiceLevel)} • ${recipe.time}`;
      info.append(title, meta);
      mainWrap.appendChild(info);

      const actions = document.createElement('div');
      actions.className = 'saved-item-actions';

      const stepsBox = document.createElement('div');
      stepsBox.hidden = true;

      const ingLine = document.createElement('p');
      ingLine.className = 'saved-item-meta';
      ingLine.textContent = `Ingredients: ${recipe.ingredients.join(', ')}`;

      const ol = document.createElement('ol');
      ol.className = 'steps-list';
      for (const s of recipe.steps) {
        const li = document.createElement('li');
        li.textContent = s;
        ol.appendChild(li);
      }
      stepsBox.append(ingLine, ol);

      const viewBtn = document.createElement('button');
      viewBtn.type = 'button';
      viewBtn.className = 'btn-secondary btn-small';
      viewBtn.setAttribute('aria-expanded', 'false');
      viewBtn.textContent = 'View steps';
      viewBtn.addEventListener('click', () => {
        const expanded = viewBtn.getAttribute('aria-expanded') === 'true';
        viewBtn.setAttribute('aria-expanded', expanded ? 'false' : 'true');
        viewBtn.textContent = expanded ? 'View steps' : 'Hide steps';
        stepsBox.hidden = expanded;
      });

      const cookBtn = document.createElement('button');
      cookBtn.type = 'button';
      cookBtn.className = 'btn-accent btn-small';
      cookBtn.textContent = '🍳 Cook';
      cookBtn.addEventListener('click', () => openCookMode(recipe, getDishServings(recipe.id)));

      const cookedBtn = document.createElement('button');
      cookedBtn.type = 'button';
      cookedBtn.className = 'btn-cooked btn-small';
      cookedBtn.textContent = '✓ Cooked this';
      cookedBtn.addEventListener('click', () => handleCookedThis(recipe, cookedBtn, null));

      const planBtn = document.createElement('button');
      planBtn.type = 'button';
      planBtn.className = 'btn-secondary btn-small';
      planBtn.textContent = '+ Plan';
      planBtn.addEventListener('click', () =>
        openMoveOrAssignDialog({
          quickAddRecipeId: recipe.id,
          servings: getDishServings(recipe.id)
        })
      );

      const removeBtn = document.createElement('button');
      removeBtn.type = 'button';
      removeBtn.className = 'btn-secondary btn-small';
      removeBtn.setAttribute('aria-label', `Remove ${recipe.name} from favourites`);
      removeBtn.textContent = 'Remove';
      removeBtn.addEventListener('click', () => toggleFavourite(recipe.id));

      actions.append(viewBtn, cookBtn, cookedBtn, planBtn, removeBtn);
      top.append(mainWrap, actions);
      item.append(top, stepsBox);
      favouritesListEl.appendChild(item);
    }
  }

  function renderHistory() {
    const todayKey = getTodayKey();
    const todayCount = state.history.filter((h) => h.dateKey === todayKey).length;
    historyCountEl.textContent = `${todayCount} today`;
    clearHistoryBtn.disabled = state.history.length === 0;
    historyListEl.replaceChildren();

    if (state.history.length === 0) {
      const empty = document.createElement('p');
      empty.className = 'empty-state';
      empty.textContent = 'Nothing logged yet. Tap "✓ Cooked this" when you make a dish!';
      historyListEl.appendChild(empty);
      return;
    }

    for (const entry of state.history) {
      const item = document.createElement('div');
      item.className = 'saved-item';

      const top = document.createElement('div');
      top.className = 'saved-item-top';

      const mainWrap = document.createElement('div');
      mainWrap.className = 'saved-item-main';
      const linkedRecipe = entry.recipeId ? getRecipeById(entry.recipeId) : null;
      mainWrap.appendChild(createRecipeMedia(linkedRecipe || null, 'thumb'));

      const info = document.createElement('div');
      const title = document.createElement('div');
      title.className = 'saved-item-title';
      title.textContent = entry.name;

      const meta = document.createElement('div');
      meta.className = 'saved-item-meta';
      const dateText = formatDateLabel(entry.dateKey);
      const timeSuffix = entry.timeLabel ? ` at ${entry.timeLabel}` : '';
      meta.textContent = `${dateText}${timeSuffix} • ${entry.diet} • ${entry.time}`;
      info.append(title, meta);
      mainWrap.appendChild(info);

      const removeBtn = document.createElement('button');
      removeBtn.type = 'button';
      removeBtn.className = 'btn-secondary btn-small';
      removeBtn.setAttribute('aria-label', `Delete ${entry.name} from history`);
      removeBtn.textContent = 'Remove';
      removeBtn.addEventListener('click', () => {
        state.history = state.history.filter((h) => h.entryId !== entry.entryId);
        saveState();
        renderHistory();
      });

      top.append(mainWrap, removeBtn);
      item.appendChild(top);
      historyListEl.appendChild(item);
    }
  }

  function renderHiddenDishes() {
    if (!hiddenDishesListEl || !hiddenCountEl) return;
    hiddenCountEl.textContent = `${state.hiddenRecipes.length} hidden`;
    hiddenDishesListEl.replaceChildren();

    if (state.hiddenRecipes.length === 0) {
      const empty = document.createElement('p');
      empty.className = 'empty-state';
      empty.textContent = 'No hidden dishes. Use "Hide this dish" on any suggestion to tuck it away.';
      hiddenDishesListEl.appendChild(empty);
      return;
    }

    for (const id of state.hiddenRecipes) {
      const recipe = getRecipeById(id);
      if (!recipe) continue;

      const row = document.createElement('div');
      row.className = 'saved-item';

      const top = document.createElement('div');
      top.className = 'saved-item-top';

      const mainWrap = document.createElement('div');
      mainWrap.className = 'saved-item-main';
      mainWrap.appendChild(createRecipeMedia(recipe, 'thumb'));

      const info = document.createElement('div');
      const title = document.createElement('div');
      title.className = 'saved-item-title';
      title.textContent = recipe.name;

      const meta = document.createElement('div');
      meta.className = 'saved-item-meta';
      meta.textContent = `${recipe.diet} • ${formatSpiceLabel(recipe.spiceLevel)} • ${recipe.time}`;
      info.append(title, meta);
      mainWrap.appendChild(info);

      const unhideBtn = document.createElement('button');
      unhideBtn.type = 'button';
      unhideBtn.className = 'btn-secondary btn-small';
      unhideBtn.textContent = 'Unhide';
      unhideBtn.setAttribute('aria-label', `Unhide ${recipe.name}`);
      unhideBtn.addEventListener('click', () => unhideRecipe(recipe.id));

      top.append(mainWrap, unhideBtn);
      row.appendChild(top);
      hiddenDishesListEl.appendChild(row);
    }
  }

  // Backup Export / Import / Reset
  function handleExportData() {
    try {
      const payload = {
        app: 'KitchenMate',
        version: DATA_VERSION,
        exportedAt: new Date().toISOString(),
        data: state
      };

      const jsonText = JSON.stringify(payload, null, 2);
      const blob = new Blob([jsonText], { type: 'application/json' });
      const url = URL.createObjectURL(blob);

      const link = document.createElement('a');
      link.href = url;
      link.download = `kitchenmate-backup-${getTodayKey()}.json`;
      document.body.appendChild(link);
      link.click();
      link.remove();

      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
      const photoCount = Object.keys(state.customPhotos).length;
      setBackupFeedback(
        `Exported backup (${state.pantryItems.length} pantry items, ${state.userRecipes.length} my recipes, ${state.favourites.length} favourites, ${photoCount} photos).`,
        false
      );
    } catch {
      setBackupFeedback('Could not export your data in this browser.', true);
    }
  }

  function validateImportPayload(parsed) {
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { ok: false, error: 'Backup file must contain a JSON object.' };
    }

    let candidate = parsed;
    if ('data' in parsed) {
      if (parsed.app && parsed.app !== 'KitchenMate') {
        return { ok: false, error: 'This file is not a KitchenMate backup.' };
      }
      if (!parsed.data || typeof parsed.data !== 'object' || Array.isArray(parsed.data)) {
        return { ok: false, error: 'Backup file is missing valid KitchenMate data.' };
      }
      candidate = {
        ...parsed.data,
        version: parsed.data.version !== undefined ? parsed.data.version : parsed.version
      };
    } else {
      const expectedKeys = [
        'pantryItems',
        'selectedIngredients',
        'customIngredients',
        'userRecipes',
        'favourites',
        'hiddenRecipes',
        'customPhotos',
        'weeklyPlan',
        'shoppingManual',
        'history',
        'mealFilter',
        'dietFilter'
      ];
      const hasAnyKey = expectedKeys.some((k) => k in candidate);
      if (!hasAnyKey) {
        return { ok: false, error: 'This JSON file does not look like KitchenMate data.' };
      }
    }

    const arrayFields = [
      'pantryItems',
      'selectedIngredients',
      'customIngredients',
      'userRecipes',
      'favourites',
      'hiddenRecipes',
      'shoppingManual',
      'shoppingRemoved',
      'history'
    ];
    for (const field of arrayFields) {
      if (field in candidate && !Array.isArray(candidate[field])) {
        return { ok: false, error: `Invalid backup format: "${field}" must be a list.` };
      }
    }

    const objectFields = ['customPhotos', 'weeklyPlan', 'dishServings', 'shoppingChecked'];
    for (const field of objectFields) {
      if (
        field in candidate &&
        (!candidate[field] || typeof candidate[field] !== 'object' || Array.isArray(candidate[field]))
      ) {
        return { ok: false, error: `Invalid backup format: "${field}" must be an object.` };
      }
    }

    const migrated = migrateState(candidate);
    if (!migrated) {
      return {
        ok: false,
        error: `Unsupported backup version (expected version ${DATA_VERSION} or earlier).`
      };
    }

    return { ok: true, state: migrated };
  }

  function handleImportFileChange(event) {
    const file = event.target.files && event.target.files[0];
    if (!file) return;

    if (file.size === 0) {
      setBackupFeedback('That file is empty.', true);
      importFileInput.value = '';
      return;
    }

    if (file.size > MAX_IMPORT_BYTES) {
      setBackupFeedback('That file is too large to be a KitchenMate backup.', true);
      importFileInput.value = '';
      return;
    }

    const reader = new FileReader();
    reader.onload = () => {
      try {
        const parsed = JSON.parse(String(reader.result || ''));
        const check = validateImportPayload(parsed);
        if (!check.ok) {
          setBackupFeedback(check.error, true);
          return;
        }

        clearUndoBanner();
        state = check.state;
        hasSuggested = state.pantryItems.length > 0;
        const writeRes = saveState();
        renderAll();
        if (!writeRes.ok && writeRes.reason === 'quota') {
          setBackupFeedback(
            'Imported data, but browser storage is full so large photos may not persist.',
            true
          );
        } else {
          setBackupFeedback(
            `Imported backup: ${state.pantryItems.length} pantry items, ${state.userRecipes.length} my recipes, ${state.favourites.length} favourites.`,
            false
          );
        }
      } catch {
        setBackupFeedback('Could not read backup: invalid JSON file.', true);
      } finally {
        importFileInput.value = '';
      }
    };
    reader.onerror = () => {
      setBackupFeedback('Failed to read the selected file.', true);
      importFileInput.value = '';
    };
    reader.readAsText(file);
  }

  function performAppReset() {
    clearUndoBanner();
    safeStorageRemove(STORAGE_KEY);
    state = getDefaultState();
    hasSuggested = false;
    searchQuery = '';
    recipeSearchQuery = '';
    if (pantrySearchInput) pantrySearchInput.value = '';
    if (recipeSearchInput) recipeSearchInput.value = '';
    resetUserRecipeForm();
    saveState();
    setCustomFeedback('', false);
    setUserRecipeFeedback('', false);
    setPlannerFeedback('', false);
    setShoppingFeedback('', false);
    renderAll();
    setBackupFeedback('KitchenMate has been reset to defaults (including my recipes, planner, shopping list, photos, and hidden dishes).', false);
  }

  function renderAll() {
    switchScreen(state.activeScreen);
    renderPantryAndChips();
    renderFilterButtons();
    renderUserRecipesList();
    renderFavourites();
    renderHistory();
    renderHiddenDishes();
    renderPlanner();
    renderShoppingList();

    if (hasSuggested || recipeSearchQuery || state.tagFilter !== 'any') {
      renderSuggestions();
    } else {
      renderInitialSuggestionsPrompt();
    }
  }

  // Event Wiring
  if (mainNavGroup) {
    mainNavGroup.addEventListener('click', (event) => {
      const btn = event.target.closest('[data-screen]');
      if (!btn) return;
      switchScreen(btn.dataset.screen);
    });
  }

  customForm.addEventListener('submit', handleAddCustomIngredient);

  clearIngredientsBtn.addEventListener('click', () => {
    clearUndoBanner();
    state.pantryItems = [];
    saveState();
    renderPantryAndChips();
    renderShoppingList();
    if (hasSuggested) renderSuggestions();
    setCustomFeedback('Cleared all pantry items.', false);
  });

  if (undoRemoveBtn) {
    undoRemoveBtn.addEventListener('click', () => {
      if (!lastRemovedItem) return;
      const itemToRestore = lastRemovedItem;
      clearUndoBanner();
      const norm = normalizeIngredient(itemToRestore.name);
      const exists = state.pantryItems.some(
        (entry) => normalizeIngredient(entry.name) === norm
      );
      if (!exists) {
        state.pantryItems.unshift(itemToRestore);
        saveState();
        renderPantryAndChips();
        renderShoppingList();
        if (hasSuggested) renderSuggestions();
      }
      setCustomFeedback(`Restored "${itemToRestore.name}" to your pantry.`, false);
    });
  }

  if (pantrySearchInput) {
    pantrySearchInput.addEventListener('input', () => {
      searchQuery = pantrySearchInput.value;
      renderPantryAndChips();
    });
  }

  if (pantrySortSelect) {
    pantrySortSelect.addEventListener('change', () => {
      const nextSort = pantrySortSelect.value;
      state.sortBy = VALID_SORTS.has(nextSort) ? nextSort : 'recent';
      saveState();
      renderPantryAndChips();
    });
  }

  mealFilterGroup.addEventListener('click', (event) => {
    const btn = event.target.closest('[data-meal]');
    if (!btn) return;
    state.mealFilter = btn.dataset.meal;
    saveState();
    renderFilterButtons();
    if (hasSuggested) renderSuggestions();
  });

  dietFilterGroup.addEventListener('click', (event) => {
    const btn = event.target.closest('[data-diet]');
    if (!btn) return;
    state.dietFilter = btn.dataset.diet;
    saveState();
    renderFilterButtons();
    if (hasSuggested) renderSuggestions();
  });

  if (timeFilterGroup) {
    timeFilterGroup.addEventListener('click', (event) => {
      const btn = event.target.closest('[data-time]');
      if (!btn) return;
      state.timeFilter = btn.dataset.time;
      saveState();
      renderFilterButtons();
      if (hasSuggested) renderSuggestions();
    });
  }

  if (spiceFilterGroup) {
    spiceFilterGroup.addEventListener('click', (event) => {
      const btn = event.target.closest('[data-spice]');
      if (!btn) return;
      state.spiceFilter = btn.dataset.spice;
      saveState();
      renderFilterButtons();
      if (hasSuggested) renderSuggestions();
    });
  }

  if (tagFilterGroup) {
    tagFilterGroup.addEventListener('click', (event) => {
      const btn = event.target.closest('[data-tag]');
      if (!btn) return;
      state.tagFilter = btn.dataset.tag;
      saveState();
      renderFilterButtons();
      renderSuggestions();
    });
  }

  if (recipeSearchInput) {
    recipeSearchInput.addEventListener('input', () => {
      recipeSearchQuery = recipeSearchInput.value;
      if (recipeSearchQuery || hasSuggested) {
        renderSuggestions();
      }
    });
  }

  suggestBtn.addEventListener('click', () => {
    renderSuggestions();
    suggestionsStatusEl.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  });

  if (surpriseBtn) {
    surpriseBtn.addEventListener('click', handleSurpriseMe);
  }

  clearHistoryBtn.addEventListener('click', () => {
    state.history = [];
    saveState();
    renderHistory();
    if (hasSuggested) renderSuggestions();
  });

  // My Recipes Form Events
  if (urAddIngBtn && urIngredientsRows) {
    urAddIngBtn.addEventListener('click', () => {
      urIngredientsRows.appendChild(createIngredientFormRow('', '1', ''));
    });
  }

  if (urAddStepBtn && urStepsRows) {
    urAddStepBtn.addEventListener('click', () => {
      urStepsRows.appendChild(createStepFormRow(''));
    });
  }

  if (urCancelEditBtn) {
    urCancelEditBtn.addEventListener('click', () => {
      resetUserRecipeForm();
      setUserRecipeFeedback('Cancelled editing.', false);
    });
  }

  if (userRecipeForm) {
    userRecipeForm.addEventListener('submit', handleSaveUserRecipe);
  }

  // Cook Mode Events
  if (cookModeCloseBtn && cookModeDialog) {
    cookModeCloseBtn.addEventListener('click', () => {
      stopCookTimer();
      cookModeDialog.close();
    });
    cookModeDialog.addEventListener('close', stopCookTimer);
  }

  if (cookModePrevBtn) {
    cookModePrevBtn.addEventListener('click', () => {
      cookModeStepIndex -= 1;
      renderCookModeStep();
    });
  }

  if (cookModeNextBtn) {
    cookModeNextBtn.addEventListener('click', () => {
      cookModeStepIndex += 1;
      renderCookModeStep();
    });
  }

  if (cookModeFinishBtn && cookModeDialog) {
    cookModeFinishBtn.addEventListener('click', () => {
      const finished = cookModeRecipe;
      stopCookTimer();
      cookModeDialog.close();
      if (finished) {
        handleCookedThis(finished, null, null);
      }
    });
  }

  if (cookModeTimerToggle && cookModeTimerDisplay) {
    cookModeTimerToggle.addEventListener('click', () => {
      if (cookModeTimerInterval) {
        stopCookTimer();
        cookModeTimerToggle.textContent = 'Resume timer';
        return;
      }
      if (cookModeTimerLeftSec <= 0) {
        cookModeTimerLeftSec = cookModeTimerTotalSec;
      }
      cookModeTimerToggle.textContent = 'Pause';
      cookModeTimerInterval = window.setInterval(() => {
        cookModeTimerLeftSec = Math.max(0, cookModeTimerLeftSec - 1);
        cookModeTimerDisplay.textContent = formatTimerMMSS(cookModeTimerLeftSec);
        if (cookModeTimerLeftSec === 0) {
          stopCookTimer();
          cookModeTimerToggle.textContent = 'Done!';
        }
      }, 1000);
    });
  }

  if (cookModeTimerReset && cookModeTimerDisplay && cookModeTimerToggle) {
    cookModeTimerReset.addEventListener('click', () => {
      stopCookTimer();
      cookModeTimerLeftSec = cookModeTimerTotalSec;
      cookModeTimerDisplay.textContent = formatTimerMMSS(cookModeTimerLeftSec);
      cookModeTimerToggle.textContent = 'Start timer';
    });
  }

  // Planner Events
  if (autoPlanBtn) {
    autoPlanBtn.addEventListener('click', handleAutoPlanWeek);
  }

  if (clearPlanBtn) {
    clearPlanBtn.addEventListener('click', () => {
      state.weeklyPlan = {};
      saveState();
      renderPlanner();
      renderShoppingList();
      setPlannerFeedback('Cleared the weekly plan.', false);
    });
  }

  if (pickerCloseBtn && pickerDialog) {
    pickerCloseBtn.addEventListener('click', () => pickerDialog.close());
  }

  if (pickerSourceTabs) {
    pickerSourceTabs.addEventListener('click', (event) => {
      const btn = event.target.closest('[data-picker-source]');
      if (!btn) return;
      pickerSource = btn.dataset.pickerSource;
      renderPickerDishList();
    });
  }

  if (pickerSearchInput) {
    pickerSearchInput.addEventListener('input', () => {
      pickerSearchQuery = pickerSearchInput.value;
      renderPickerDishList();
    });
  }

  if (moveCancelBtn && moveSlotDialog) {
    moveCancelBtn.addEventListener('click', () => {
      moveSourceSlot = null;
      moveSlotDialog.close();
    });
  }

  if (moveConfirmBtn && moveSlotDialog) {
    moveConfirmBtn.addEventListener('click', () => {
      if (!moveSourceSlot) return;
      const targetDay = moveDaySelect.value;
      const targetMeal = moveMealSelect.value;

      if (moveSourceSlot.quickAddRecipeId) {
        assignDishToSlot(
          targetDay,
          targetMeal,
          moveSourceSlot.quickAddRecipeId,
          moveSourceSlot.servings || 2
        );
        setPlannerFeedback(`Added dish to ${formatDateLabel(targetDay)} ${targetMeal}.`, false);
      } else if (
        moveSourceSlot.dateKey !== targetDay ||
        moveSourceSlot.slotName !== targetMeal
      ) {
        const srcData =
          state.weeklyPlan[moveSourceSlot.dateKey] &&
          state.weeklyPlan[moveSourceSlot.dateKey][moveSourceSlot.slotName];
        if (srcData) {
          delete state.weeklyPlan[moveSourceSlot.dateKey][moveSourceSlot.slotName];
          if (Object.keys(state.weeklyPlan[moveSourceSlot.dateKey]).length === 0) {
            delete state.weeklyPlan[moveSourceSlot.dateKey];
          }
          if (!state.weeklyPlan[targetDay]) state.weeklyPlan[targetDay] = {};
          state.weeklyPlan[targetDay][targetMeal] = srcData;
          saveState();
          renderPlanner();
          renderShoppingList();
        }
      }

      moveSourceSlot = null;
      moveSlotDialog.close();
    });
  }

  // Shopping Events
  if (manualShoppingForm) {
    manualShoppingForm.addEventListener('submit', handleAddManualShoppingItem);
  }

  if (copyShoppingBtn) {
    copyShoppingBtn.addEventListener('click', handleCopyShoppingList);
  }

  if (printShoppingBtn) {
    printShoppingBtn.addEventListener('click', () => {
      window.print();
    });
  }

  if (clearBoughtBtn) {
    clearBoughtBtn.addEventListener('click', () => {
      const items = buildCombinedShoppingItems();
      for (const item of items) {
        if (!item.checked) continue;
        if (item.isManual) {
          state.shoppingManual = state.shoppingManual.filter((m) => m.id !== item.manualId);
        } else if (!state.shoppingRemoved.includes(item.norm)) {
          state.shoppingRemoved.push(item.norm);
        }
        delete state.shoppingChecked[item.key];
      }
      saveState();
      renderShoppingList();
      setShoppingFeedback('Cleared ticked items from your shopping list.', false);
    });
  }

  if (boughtSkipBtn && boughtPantryDialog) {
    boughtSkipBtn.addEventListener('click', () => {
      pendingBoughtItem = null;
      boughtPantryDialog.close();
    });
  }

  if (boughtAddBtn && boughtPantryDialog) {
    boughtAddBtn.addEventListener('click', () => {
      if (pendingBoughtItem) {
        const qty = boughtQtyInput ? boughtQtyInput.value : '';
        const exp = boughtExpiryInput ? boughtExpiryInput.value : '';
        addOrTogglePantryItem(pendingBoughtItem.name, {
          quantity: qty,
          expiryDate: exp,
          toggleIfExists: false,
          updateIfExists: true
        });
        setShoppingFeedback(`Added "${pendingBoughtItem.name}" to your pantry.`, false);
      }
      pendingBoughtItem = null;
      boughtPantryDialog.close();
    });
  }

  // Photo, Quality Check & Dialog Events
  if (recipePhotoInput) {
    recipePhotoInput.addEventListener('change', handleRecipePhotoSelected);
  }

  if (runQualityCheckBtn && qualityReportOutput) {
    runQualityCheckBtn.addEventListener('click', () => {
      if (typeof window.runKitchenMateQualityCheck !== 'function') {
        qualityReportOutput.hidden = false;
        qualityReportOutput.textContent = 'quality-check.js is not loaded.';
        return;
      }
      const report = window.runKitchenMateQualityCheck();
      qualityReportOutput.hidden = false;
      const lines = [
        `Checked ${report.totalRecipes} built-in recipes and ${report.totalIngredients} picker ingredients.`,
        report.ok
          ? 'PASS: 0 issues found!'
          : `FAIL: ${report.issues.length} issue(s) found:\n- ${report.issues.join('\n- ')}`
      ];
      qualityReportOutput.textContent = lines.join('\n');
    });
  }

  if (cookedKeepBtn && cookedDialog) {
    cookedKeepBtn.addEventListener('click', () => cookedDialog.close());
  }

  if (cookedDeductBtn && cookedDialog && cookedChecklistEl) {
    cookedDeductBtn.addEventListener('click', () => {
      const tickedIds = new Set();
      cookedChecklistEl.querySelectorAll('input[type="checkbox"]').forEach((cb) => {
        if (cb.checked) tickedIds.add(cb.value);
      });
      if (tickedIds.size > 0) {
        state.pantryItems = state.pantryItems.filter((item) => !tickedIds.has(item.id));
        saveState();
        renderPantryAndChips();
        renderShoppingList();
        if (hasSuggested) renderSuggestions();
        setCustomFeedback(
          `Removed ${tickedIds.size} used ingredient${tickedIds.size === 1 ? '' : 's'} from your pantry.`,
          false
        );
      }
      cookedDialog.close();
    });
  }

  if (exportDataBtn) {
    exportDataBtn.addEventListener('click', handleExportData);
  }

  if (importDataBtn && importFileInput) {
    importDataBtn.addEventListener('click', () => importFileInput.click());
    importFileInput.addEventListener('change', handleImportFileChange);
  }

  if (resetAppBtn) {
    resetAppBtn.addEventListener('click', () => {
      if (resetDialog && typeof resetDialog.showModal === 'function') {
        resetDialog.showModal();
      } else if (
        window.confirm(
          'Reset KitchenMate? This clears all saved ingredients, my recipes, planner, shopping list, photos, hidden dishes, favourites, and cooking history.'
        )
      ) {
        performAppReset();
      }
    });
  }

  if (resetCancelBtn && resetDialog) {
    resetCancelBtn.addEventListener('click', () => resetDialog.close());
  }

  if (resetConfirmBtn && resetDialog) {
    resetConfirmBtn.addEventListener('click', () => {
      resetDialog.close();
      performAppReset();
    });
  }

  // Register Service Worker only on http/https (keeps file:// error-free)
  if (
    'serviceWorker' in navigator &&
    (window.location.protocol === 'https:' || window.location.protocol === 'http:')
  ) {
    window.addEventListener('load', () => {
      try {
        navigator.serviceWorker.register('./sw.js').catch(() => {});
      } catch {
        // Ignore service worker registration errors.
      }
    });
  }

  // Initial Render
  resetUserRecipeForm();
  renderAll();
})();
