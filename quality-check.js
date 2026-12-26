// KitchenMate Recipe Quality Check
// Works both in the browser (via window.runKitchenMateQualityCheck) and directly with Node (`node quality-check.js`).

(function (root) {
  'use strict';

  function runRecipeQualityCheck(dataArg, synonymsArg) {
    const data = dataArg || (typeof window !== 'undefined' && window.KITCHENMATE_DATA);
    const synonyms = synonymsArg || (typeof window !== 'undefined' && window.KITCHENMATE_SYNONYMS);

    const issues = [];
    if (!data || !Array.isArray(data.recipes)) {
      return {
        ok: false,
        totalRecipes: 0,
        totalIngredients: 0,
        issues: ['KITCHENMATE_DATA.recipes is missing or not an array.']
      };
    }

    const clean = (s) => String(s || '').trim().toLowerCase().replace(/\s+/g, ' ');
    const knownKeys = new Set();

    for (const staple of data.pantryStaples || []) {
      knownKeys.add(clean(staple));
    }
    for (const group of data.ingredientGroups || []) {
      for (const item of group.items || []) {
        knownKeys.add(clean(item));
      }
    }
    if (synonyms && Array.isArray(synonyms.groups)) {
      for (const g of synonyms.groups) {
        knownKeys.add(clean(g.canonical));
        for (const a of g.aliases || []) {
          knownKeys.add(clean(a));
        }
      }
    }
    for (const [k, v] of Object.entries(data.ingredientAliases || {})) {
      knownKeys.add(clean(k));
      knownKeys.add(clean(v));
    }

    const validMeals = new Set(['Breakfast', 'Lunch', 'Snack', 'Dinner']);
    const validDiets = new Set(['Veg', 'Egg', 'Non-veg']);
    const validSpices = new Set(['mild', 'medium', 'spicy']);
    const seenIds = new Set();

    for (let i = 0; i < data.recipes.length; i += 1) {
      const r = data.recipes[i];
      const label = r && r.id ? `Recipe "${r.id}"` : `Recipe #${i + 1}`;

      if (!r || typeof r !== 'object') {
        issues.push(`${label}: entry is not an object.`);
        continue;
      }

      if (typeof r.id !== 'string' || !/^[a-z0-9-]+$/.test(r.id)) {
        issues.push(`${label}: id must be lowercase letters/numbers/hyphens with no spaces.`);
      } else if (seenIds.has(r.id)) {
        issues.push(`${label}: duplicate id "${r.id}".`);
      } else {
        seenIds.add(r.id);
      }

      if (typeof r.name !== 'string' || !r.name.trim()) {
        issues.push(`${label}: missing name.`);
      }
      if (typeof r.emoji !== 'string' || !r.emoji.trim()) {
        issues.push(`${label}: missing emoji.`);
      }
      if (!Array.isArray(r.mealTypes) || r.mealTypes.length === 0) {
        issues.push(`${label}: mealTypes must be a non-empty array.`);
      } else {
        for (const m of r.mealTypes) {
          if (!validMeals.has(m)) {
            issues.push(`${label}: invalid mealType "${m}".`);
          }
        }
      }

      if (!validDiets.has(r.diet)) {
        issues.push(`${label}: invalid diet "${r.diet}".`);
      }
      if (!validSpices.has(r.spiceLevel)) {
        issues.push(`${label}: invalid spiceLevel "${r.spiceLevel}".`);
      }
      if (typeof r.time !== 'string' || !r.time.trim()) {
        issues.push(`${label}: missing time string.`);
      }
      if (typeof r.timeMinutes !== 'number' || r.timeMinutes <= 0) {
        issues.push(`${label}: timeMinutes must be a positive number.`);
      }
      if (typeof r.defaultServings !== 'number' || r.defaultServings <= 0) {
        issues.push(`${label}: defaultServings must be a positive number.`);
      }
      if (!Array.isArray(r.tags)) {
        issues.push(`${label}: tags must be an array.`);
      }

      if (!Array.isArray(r.ingredients) || r.ingredients.length === 0) {
        issues.push(`${label}: ingredients list cannot be empty.`);
      } else {
        for (const ing of r.ingredients) {
          const key = clean(ing);
          if (!key) {
            issues.push(`${label}: empty ingredient entry.`);
          } else if (!knownKeys.has(key)) {
            issues.push(`${label}: unrecognised ingredient "${ing}" (not in picker or synonyms).`);
          }
          if (
            !r.ingredientQuantities ||
            !r.ingredientQuantities[ing] ||
            typeof r.ingredientQuantities[ing].amount !== 'number'
          ) {
            issues.push(`${label}: missing quantity spec for "${ing}".`);
          }
        }
      }

      if (!Array.isArray(r.steps) || r.steps.length === 0) {
        issues.push(`${label}: steps list cannot be empty.`);
      } else if (r.steps.some((s) => typeof s !== 'string' || !s.trim())) {
        issues.push(`${label}: contains an empty step.`);
      }
    }

    const totalIngredients = (data.ingredientGroups || []).reduce(
      (sum, g) => sum + (g.items ? g.items.length : 0),
      0
    );

    return {
      ok: issues.length === 0,
      totalRecipes: data.recipes.length,
      totalIngredients,
      issues
    };
  }

  if (typeof window !== 'undefined') {
    window.runKitchenMateQualityCheck = function () {
      return runRecipeQualityCheck(window.KITCHENMATE_DATA, window.KITCHENMATE_SYNONYMS);
    };
  }

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = { runRecipeQualityCheck };
    if (require.main === module) {
      const fs = require('fs');
      const path = require('path');
      const dir = __dirname;
      global.window = {};
      eval(fs.readFileSync(path.join(dir, 'synonyms.js'), 'utf8'));
      eval(fs.readFileSync(path.join(dir, 'recipes.js'), 'utf8'));
      const report = runRecipeQualityCheck(
        global.window.KITCHENMATE_DATA,
        global.window.KITCHENMATE_SYNONYMS
      );
      console.log(`Checked ${report.totalRecipes} recipes and ${report.totalIngredients} picker ingredients.`);
      if (report.ok) {
        console.log('ALL QUALITY CHECKS PASSED (0 issues).');
      } else {
        console.error(`Found ${report.issues.length} issue(s):`);
        report.issues.forEach((msg) => console.error(' - ' + msg));
        process.exitCode = 1;
      }
    }
  }
})(this);
