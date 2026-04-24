(() => {
  "use strict";

  // Quick-Platter (快捷拼盘) - SillyTavern 1.15 extension
  // Notes:
  // - This file is migrated from your script (modules 1-3).
  // - We keep DOM/event-based radial menu behavior, but ensure we bind safely and only once.

  const EXT = {
    id: "quick-platter",
    logPrefix: "[Quick-Platter]",
    // Chat selectors are the main stability risk; keep them centralized.
    selectors: {
      chat: "#chat",
      message: ".mes",
      messageEditBtn: ".mes_edit",
      messageDeleteBtn: ".mes_edit_delete",
      messageDoneBtn: ".mes_edit_done",
    },
  };

  const log = (...args) => console.log(EXT.logPrefix, ...args);

  function getHostWindow() {
    const candidates = [window, window.parent, window.top];
    for (const w of candidates) {
      try {
        if (w && w.$ && w.document) return w;
      } catch (e) {}
    }
    return window;
  }

  function parentWin() {
    return getHostWindow();
  }

  function parent$() {
    return parentWin().$ || window.$;
  }

  function getContext() {
    const w = parentWin();
    return w?.SillyTavern?.getContext?.() || window.SillyTavern?.getContext?.();
  }

  // =========================================================
  // Module 1: Preset Tagger (重构版 - 仅B界面)
  // =========================================================
  const PresetTagger = (() => {
    const QUICK_MENU_ID = "preset-tagger-quick-menu";
    const QUICK_OVER_ID = "preset-tagger-quick-overlay";
    const EDITOR_ID = "preset-tagger-editor";
    const STYLE_ID = "preset-tagger-styles";

    const SETTINGS_PATH = "scripts/extensions/third-party/preset-tagger";
    const SETTINGS_FILENAME = "presetTagger_settings.json";

    const PLACEHOLDER_PROMPT_IDS = [
      "worldInfoBefore",
      "personaDescription",
      "charDescription",
      "charPersonality",
      "scenario",
      "worldInfoAfter",
      "dialogueExamples",
      "chatHistory",
    ];

    let isInitialized = false;
    let settings = { presetGroups: {}, theme: "dark", fontSizeLevel: 0, quickMenuState: {}, groupCollapseState: {}, hiddenPrompts: {} };
    let allPresetsCache = null;

    // 管理态
    let manageMode = false;
    let manageSelected = new Set();
    let showHiddenItems = false;

    const escapeHtml = (text) =>
      String(text ?? "")
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;")
        .replace(/'/g, "&#39;");

    const clamp = (val, min, max) => Math.max(min, Math.min(max, val));

    function getPromptKey(prompt) {
      if (!prompt) return null;
      const identifier = (prompt.identifier ?? "").trim();
      if (identifier) return `identifier:${identifier}`;
      const idStr = String(prompt.id ?? "").trim();
      if (idStr) return `id:${idStr}`;
      const name = (prompt.name ?? "").trim();
      if (name) return `name:${name}`;
      return null;
    }

    function findPromptByKey(preset, key) {
      if (!preset?.prompts || !key) return null;
      const colonIdx = key.indexOf(":");
      if (colonIdx === -1) return null;
      const type = key.substring(0, colonIdx);
      const value = key.substring(colonIdx + 1);
      if (!value) return null;
      switch (type) {
        case "identifier":
          return preset.prompts.find((p) => (p.identifier ?? "").trim() === value);
        case "name":
          return preset.prompts.find((p) => (p.name ?? "").trim() === value);
        case "id":
          return preset.prompts.find((p) => String(p.id) === value);
        default:
          return null;
      }
    }

    function dedupePreserveOrder(arr) {
      const seen = new Set();
      const out = [];
      (Array.isArray(arr) ? arr : []).forEach((v) => {
        if (!seen.has(v)) {
          seen.add(v);
          out.push(v);
        }
      });
      return out;
    }

    function isSelectablePrompt(p, includeBuiltin = false) {
      const identifier = (p.identifier ?? "").trim();
      const idStr = String(p.id ?? "").trim();
      const isBuiltin = PLACEHOLDER_PROMPT_IDS.includes(identifier) || PLACEHOLDER_PROMPT_IDS.includes(idStr);
      if (isBuiltin && !includeBuiltin) return false;
      return !!(p.name ?? "").trim() || isBuiltin;
    }

    function isBuiltinPrompt(p) {
      const identifier = (p.identifier ?? "").trim();
      const idStr = String(p.id ?? "").trim();
      return PLACEHOLDER_PROMPT_IDS.includes(identifier) || PLACEHOLDER_PROMPT_IDS.includes(idStr);
    }

    function getSelectablePrompts(preset, includeBuiltin = false) {
      return (preset?.prompts || []).filter(p => isSelectablePrompt(p, includeBuiltin));
    }

    function getSelectableKeys(preset) {
      const keys = [];
      getSelectablePrompts(preset, true).forEach((p) => {
        const k = getPromptKey(p);
        if (k) keys.push(k);
      });
      return keys;
    }

    function getPresetOrderMap(preset) {
      const map = new Map();
      let idx = 0;
      getSelectablePrompts(preset, true).forEach((p) => {
        const k = getPromptKey(p);
        if (!k) return;
        if (!map.has(k)) map.set(k, idx++);
      });
      return map;
    }

    function sortKeysByPresetOrder(preset, keys) {
      const order = getPresetOrderMap(preset);
      return (Array.isArray(keys) ? keys : [])
        .filter((k) => order.has(k))
        .slice()
        .sort((a, b) => order.get(a) - order.get(b));
    }

    // ========== entryGrouping 双向同步 ==========

    function resolveEntryGroupingIdentifierToPromptKey(preset, raw) {
      const s = String(raw ?? "").trim();
      if (!s) return null;
      if (s.includes(":")) {
        const p = findPromptByKey(preset, s);
        return p ? getPromptKey(p) : null;
      }
      let p = (preset?.prompts || []).find(x => String(x?.identifier ?? "").trim() === s);
      if (p) return getPromptKey(p);
      p = (preset?.prompts || []).find(x => String(x?.id ?? "").trim() === s);
      if (p) return getPromptKey(p);
      p = (preset?.prompts || []).find(x => String(x?.name ?? "").trim() === s);
      if (p) return getPromptKey(p);
      return null;
    }

    function getGroupsFromPresetEntryGrouping(presetName, preset, allKeys) {
      const ext = preset?.extensions || {};
      const entryGrouping = Array.isArray(ext.entryGrouping)
        ? ext.entryGrouping
        : Array.isArray(ext.entry_grouping)
          ? ext.entry_grouping
          : Array.isArray(preset?.entryGrouping)
            ? preset.entryGrouping
            : Array.isArray(preset?.entry_grouping)
              ? preset.entry_grouping
              : null;

      if (!entryGrouping || !entryGrouping.length) {
        const savedGroups = settings.presetGroups?.[presetName] || [];
        // 同步折叠状态
        if (Array.isArray(savedGroups)) {
          savedGroups.forEach(group => {
            const gName = String(group?.name ?? "").trim();
            if (gName && settings.groupCollapseState?.[presetName]?.[gName] !== undefined) {
              group.collapsed = !!settings.groupCollapseState[presetName][gName];
            }
          });
        }
        return savedGroups;
      }

      const selectablePrompts = getSelectablePrompts(preset, true);
      const orderedKeys = selectablePrompts.map(getPromptKey).filter(Boolean);
      const allKeySet = new Set(Array.isArray(allKeys) ? allKeys : []);

      const used = new Set();
      const out = [];

      for (const g of entryGrouping) {
        const name = String(g?.name ?? "分组").trim() || "分组";
        const startKey = resolveEntryGroupingIdentifierToPromptKey(
          preset,
          g?.startIdentifier ?? g?.start_identifier
        );
        const endKey = resolveEntryGroupingIdentifierToPromptKey(
          preset,
          g?.endIdentifier ?? g?.end_identifier
        );
        if (!startKey || !endKey) continue;

        const i0 = orderedKeys.indexOf(startKey);
        const i1 = orderedKeys.indexOf(endKey);
        if (i0 === -1 || i1 === -1) continue;

        const a = Math.min(i0, i1);
        const b = Math.max(i0, i1);

        const items = orderedKeys
          .slice(a, b + 1)
          .filter(k => allKeySet.has(k) && !used.has(k));

        if (!items.length) continue;
        items.forEach(k => used.add(k));

        const isCollapsed = settings.groupCollapseState?.[presetName]?.[name] ?? false;
        out.push({ name, items, collapsed: isCollapsed });
      }

      const savedGroups = settings.presetGroups?.[presetName];
      if (Array.isArray(savedGroups) && savedGroups.length) {
        out.forEach((group, idx) => {
          const s = savedGroups[idx];
          if (s && String(s.name ?? "").trim() === group.name) {
            group.collapsed = !!s.collapsed;
            return;
          }
          const byName = savedGroups.find(x => String(x?.name ?? "").trim() === group.name);
          if (byName) group.collapsed = !!byName.collapsed;
        });
      }

      return out;
    }

    function promptKeyToEntryIdentifier(preset, promptKey) {
      const p = findPromptByKey(preset, promptKey);
      if (!p) return String(promptKey);
      const identifier = String(p.identifier ?? "").trim();
      if (identifier) return identifier;
      const idStr = String(p.id ?? "").trim();
      if (idStr) return idStr;
      const name = String(p.name ?? "").trim();
      if (name) return name;
      return String(promptKey);
    }

    function groupsToEntryGrouping(preset, groups) {
      const out = [];
      (Array.isArray(groups) ? groups : []).forEach((g, idx) => {
        const name = String(g?.name ?? "").trim() || "分组";
        const orderedKeys = sortKeysByPresetOrder(preset, g.items || []);
        if (!orderedKeys.length) return;
        out.push({
          id: `preset-tagger-${Date.now()}-${idx}`,
          name,
          startIdentifier: promptKeyToEntryIdentifier(preset, orderedKeys[0]),
          endIdentifier: promptKeyToEntryIdentifier(preset, orderedKeys[orderedKeys.length - 1]),
          mode: "inclusive",
        });
      });
      return out;
    }

    async function syncGroupsToPresetEntryGrouping(presetName) {
      if (!parentWin().TavernHelper?.updatePresetWith) return;
      const groups = settings.presetGroups?.[presetName] || [];

      await parentWin().TavernHelper.updatePresetWith(presetName, (preset) => {
        if (!preset.extensions) preset.extensions = {};
        const grouping = groupsToEntryGrouping(preset, groups);
        preset.extensions.entryGrouping = grouping;
        preset.extensions.entry_grouping = grouping;
      });

      const loadedName = parentWin().TavernHelper.getLoadedPresetName?.();
      if (loadedName === presetName) {
        await parentWin().TavernHelper.updatePresetWith("in_use", (preset) => {
          if (!preset.extensions) preset.extensions = {};
          const grouping = groupsToEntryGrouping(preset, groups);
          preset.extensions.entryGrouping = grouping;
          preset.extensions.entry_grouping = grouping;
        });
      }
    }

    // ========== 设置持久化 ==========

    async function ensureDirectoryExists() {
      try {
        const response = await fetch("/api/files/exists", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ path: SETTINGS_PATH }),
        });
        const result = await response.json();
        if (!result.exists) {
          await fetch("/api/files/mkdir", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ path: SETTINGS_PATH }),
          });
        }
      } catch (e) {
        log("创建目录失败:", e);
      }
    }

    async function saveSettingsToFile() {
      try {
        const context = parentWin().SillyTavern?.getContext?.();
        if (context?.saveExtensionSettings) {
          if (!context.extensionSettings) context.extensionSettings = {};
          context.extensionSettings.presetTagger = settings;
          await context.saveExtensionSettings();
          return true;
        }
        const filePath = `${SETTINGS_PATH}/${SETTINGS_FILENAME}`;
        const response = await fetch("/api/files/write", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ path: filePath, content: JSON.stringify(settings, null, 2) }),
        });
        if (response.ok) return true;
        throw new Error("保存失败");
      } catch (e) {
        localStorage.setItem("presetTagger_settings", JSON.stringify(settings));
        return false;
      }
    }

    async function loadSettingsFromFile() {
      const defaults = { presetGroups: {}, theme: "dark", fontSizeLevel: 0, quickMenuState: {}, groupCollapseState: {}, hiddenPrompts: {} };
      try {
        const context = parentWin().SillyTavern?.getContext?.();
        if (context?.extensionSettings?.presetTagger) {
          settings = { ...defaults, ...context.extensionSettings.presetTagger };
          processLoadedSettings();
          return;
        }
        const filePath = `${SETTINGS_PATH}/${SETTINGS_FILENAME}`;
        const response = await fetch("/api/files/read", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ path: filePath }),
        });
        if (response.ok) {
          const content = await response.text();
          settings = { ...defaults, ...JSON.parse(content) };
          processLoadedSettings();
          return;
        }
        throw new Error("加载失败");
      } catch (e) {
        try {
          const saved = localStorage.getItem("presetTagger_settings");
          if (saved) settings = { ...defaults, ...JSON.parse(saved) };
          else settings = defaults;
        } catch (err) {
          settings = defaults;
        }
        processLoadedSettings();
      }
    }

    function processLoadedSettings() {
      if (!settings.groupCollapseState) settings.groupCollapseState = {};
      if (!settings.presetGroups) settings.presetGroups = {};
      if (!settings.quickMenuState) settings.quickMenuState = {};
      if (!settings.hiddenPrompts) settings.hiddenPrompts = {};

      // 兼容旧数据：presetGroups 里的 items 格式化
      for (const presetName in settings.presetGroups) {
        const groups = settings.presetGroups[presetName];
        if (Array.isArray(groups)) {
          groups.forEach((group) => {
            if (Array.isArray(group.items)) {
              group.items = group.items.map((item) =>
                typeof item === "string" && item.includes(":") ? item : `id:${String(item)}`
              );
            }
          });
        }
      }
    }

    let saveTimeout = null;
    function saveSettings() {
      if (saveTimeout) clearTimeout(saveTimeout);
      saveTimeout = setTimeout(() => saveSettingsToFile(), 500);
    }

    function getAllPresets() {
      if (allPresetsCache) return allPresetsCache;
      const allPresets = {};
      try {
        const names = parentWin().TavernHelper.getPresetNames();
        for (const name of names) {
          try {
            const preset = parentWin().TavernHelper.getPreset(name);
            if (preset && Array.isArray(preset.prompts)) allPresets[name] = preset;
          } catch (e) {}
        }
      } catch (e) {
        log("获取预设出错:", e);
      }
      allPresetsCache = allPresets;
      return allPresets;
    }

    function invalidateCache() {
      allPresetsCache = null;
    }

    function applyTheme() {
      const body = parentWin().document.body;
      if (settings.theme === "light") {
        body.classList.add("pt-theme-light");
      } else {
        body.classList.remove("pt-theme-light");
      }
    }

    function applyFontSize() {
      const p$ = parent$();
      const $targets = p$(`#${QUICK_MENU_ID}, #${EDITOR_ID}`);
      if ($targets.length) $targets.css("font-size", `${14 + settings.fontSizeLevel}px`);
    }

    function changeFontSize(delta) {
      settings.fontSizeLevel = clamp(settings.fontSizeLevel + delta, -3, 5);
      applyFontSize();
      saveSettings();
    }

    async function switchPreset(presetName) {
      if (!parentWin().TavernHelper?.loadPreset) {
        toastr.error("无法切换预设：API不可用");
        return false;
      }
      try {
        const loadedName = parentWin().TavernHelper.getLoadedPresetName();
        if (presetName === loadedName) {
          toastr.info(`当前已是 "${presetName}"`);
          return false;
        }
        toastr.info(`正在切换到 "${presetName}"...`);
        await parentWin().TavernHelper.loadPreset(presetName);
        invalidateCache();
        toastr.success(`已切换到 "${presetName}"`);
        return true;
      } catch (e) {
        toastr.error(`切换预设失败: ${e.message || "未知错误"}`);
        return false;
      }
    }

    async function togglePromptState(promptKey, isEnabled) {
      if (!parentWin().TavernHelper?.updatePresetWith) return;
      try {
        await parentWin().TavernHelper.updatePresetWith("in_use", (preset) => {
          const prompt = findPromptByKey(preset, promptKey);
          if (prompt) prompt.enabled = isEnabled;
          return preset;
        });
        const loadedName = parentWin().TavernHelper.getLoadedPresetName();
        if (loadedName) {
          await parentWin().TavernHelper.updatePresetWith(loadedName, (preset) => {
            const prompt = findPromptByKey(preset, promptKey);
            if (prompt) prompt.enabled = isEnabled;
            return preset;
          });
        }
      } catch (e) {
        log("切换状态出错:", e);
      }
    }

    async function toggleMultiplePrompts(promptKeys, isEnabled) {
      if (!parentWin().TavernHelper?.updatePresetWith || !promptKeys.length) return;
      try {
        const keySet = new Set(promptKeys);
        await parentWin().TavernHelper.updatePresetWith("in_use", (preset) => {
          preset.prompts.forEach((p) => {
            const key = getPromptKey(p);
            if (keySet.has(key)) p.enabled = isEnabled;
          });
          return preset;
        });
        const loadedName = parentWin().TavernHelper.getLoadedPresetName();
        if (loadedName) {
          await parentWin().TavernHelper.updatePresetWith(loadedName, (preset) => {
            preset.prompts.forEach((p) => {
              const key = getPromptKey(p);
              if (keySet.has(key)) p.enabled = isEnabled;
            });
            return preset;
          });
        }
      } catch (e) {
        log("批量切换出错:", e);
      }
    }

    async function updatePromptInPreset(presetName, promptKey, newName, newContent) {
      if (!parentWin().TavernHelper?.updatePresetWith) {
        toastr.error("无法保存：API不可用");
        return false;
      }
      try {
        const loadedName = parentWin().TavernHelper.getLoadedPresetName();
        await parentWin().TavernHelper.updatePresetWith(presetName, (preset) => {
          const prompt = findPromptByKey(preset, promptKey);
          if (prompt) {
            if (newName !== undefined && newName !== null) prompt.name = newName;
            if (newContent !== undefined && newContent !== null) prompt.content = newContent;
          }
          return preset;
        });
        if (presetName === loadedName) {
          await parentWin().TavernHelper.updatePresetWith("in_use", (preset) => {
            const prompt = findPromptByKey(preset, promptKey);
            if (prompt) {
              if (newName !== undefined && newName !== null) prompt.name = newName;
              if (newContent !== undefined && newContent !== null) prompt.content = newContent;
            }
            return preset;
          });
        }
        invalidateCache();
        return true;
      } catch (e) {
        toastr.error("保存失败: " + e.message);
        return false;
      }
    }

    function clonePromptData(prompt) {
      try {
        if (typeof structuredClone === "function") return structuredClone(prompt);
      } catch (e) {}
      return JSON.parse(JSON.stringify(prompt));
    }

    function makeDuplicatePrompt(prompt) {
      const copy = clonePromptData(prompt);

      if (copy.identifier !== undefined && String(copy.identifier).trim()) {
        copy.identifier = `${String(copy.identifier).trim()}_copy_${Date.now()}`;
      } else {
        copy.id = `copy_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
      }

      const baseName = String(copy.name || copy.identifier || "未命名").trim() || "未命名";
      copy.name = `${baseName}（副本）`;

      return copy;
    }

    async function duplicatePromptInPreset(presetName, promptKey) {
      if (!parentWin().TavernHelper?.updatePresetWith) {
        toastr.error("无法复制：API不可用");
        return false;
      }

      try {
        const loadedName = parentWin().TavernHelper.getLoadedPresetName();
        let duplicatedKey = null;

        const duplicateFn = (preset) => {
          if (!Array.isArray(preset.prompts)) return preset;

          const prompt = findPromptByKey(preset, promptKey);
          if (!prompt) return preset;

          const idx = preset.prompts.indexOf(prompt);
          if (idx < 0) return preset;

          const copy = makeDuplicatePrompt(prompt);
          duplicatedKey = getPromptKey(copy);

          preset.prompts.splice(idx + 1, 0, copy);
          return preset;
        };

        await parentWin().TavernHelper.updatePresetWith(presetName, duplicateFn);

        if (presetName === loadedName) {
          await parentWin().TavernHelper.updatePresetWith("in_use", duplicateFn);
        }

        const groups = settings.presetGroups?.[presetName];
        if (duplicatedKey && Array.isArray(groups)) {
          groups.forEach((group) => {
            if (!Array.isArray(group.items)) return;
            const idx = group.items.indexOf(promptKey);
            if (idx >= 0) group.items.splice(idx + 1, 0, duplicatedKey);
          });
          await syncGroupsToPresetEntryGrouping(presetName);
          saveSettings();
        }

        invalidateCache();
        return duplicatedKey || true;
      } catch (e) {
        toastr.error("复制失败: " + e.message);
        return false;
      }
    }

    async function deletePromptFromPreset(presetName, promptKey) {
      if (!parentWin().TavernHelper?.updatePresetWith) {
        toastr.error("无法删除：API不可用");
        return false;
      }

      try {
        const loadedName = parentWin().TavernHelper.getLoadedPresetName();
        const activeData = parentWin().TavernHelper.getPreset("in_use");
        const allPresets = getAllPresets();
        const prompt = findPromptByKey(activeData, promptKey) || findPromptByKey(allPresets[presetName], promptKey);

        if (prompt && isBuiltinPrompt(prompt)) {
          toastr.warning("内置条目不允许删除");
          return false;
        }

        const deleteFn = (preset) => {
          if (!Array.isArray(preset.prompts)) return preset;
          preset.prompts = preset.prompts.filter((p) => getPromptKey(p) !== promptKey);
          return preset;
        };

        await parentWin().TavernHelper.updatePresetWith(presetName, deleteFn);

        if (presetName === loadedName) {
          await parentWin().TavernHelper.updatePresetWith("in_use", deleteFn);
        }

        if (Array.isArray(settings.presetGroups?.[presetName])) {
          settings.presetGroups[presetName].forEach((group) => {
            if (!Array.isArray(group.items)) return;
            group.items = group.items.filter((k) => k !== promptKey);
          });
          settings.presetGroups[presetName] = settings.presetGroups[presetName].filter(
            (group) => Array.isArray(group.items) && group.items.length > 0
          );
          await syncGroupsToPresetEntryGrouping(presetName);
        }

        if (Array.isArray(settings.hiddenPrompts?.[presetName])) {
          settings.hiddenPrompts[presetName] = settings.hiddenPrompts[presetName].filter((k) => k !== promptKey);
          if (!settings.hiddenPrompts[presetName].length) delete settings.hiddenPrompts[presetName];
        }

        manageSelected.delete(promptKey);

        saveSettings();
        invalidateCache();
        return true;
      } catch (e) {
        toastr.error("删除失败: " + e.message);
        return false;
      }
    }

    async function reorderPromptsInPreset(presetName, newOrderKeys) {
      if (!parentWin().TavernHelper?.updatePresetWith) {
        toastr.error("无法保存：API不可用");
        return false;
      }
      try {
        const loadedName = parentWin().TavernHelper.getLoadedPresetName();

        const reorderFn = (preset) => {
          if (!Array.isArray(preset.prompts)) return preset;

          // 建立 newOrderKeys 的目标顺序索引
          const keyToNewOrder = new Map();
          newOrderKeys.forEach((k, i) => keyToNewOrder.set(k, i));

          // 找出原数组中属于 newOrderKeys 的条目及其原始位置
          const slots = []; // 原数组中这些条目占据的位置索引
          const items = []; // 对应的 prompt 对象

          preset.prompts.forEach((p, idx) => {
            const key = getPromptKey(p);
            if (key && keyToNewOrder.has(key)) {
              slots.push(idx);
              items.push({ prompt: p, newOrder: keyToNewOrder.get(key) });
            }
          });

          // 按新顺序排列
          items.sort((a, b) => a.newOrder - b.newOrder);

          // 把排好序的条目填回原来的槽位，其他条目完全不动
          slots.forEach((slotIdx, i) => {
            preset.prompts[slotIdx] = items[i].prompt;
          });

          return preset;
        };

        await parentWin().TavernHelper.updatePresetWith(presetName, reorderFn);

        if (presetName === loadedName) {
          await parentWin().TavernHelper.updatePresetWith("in_use", reorderFn);
        }

        invalidateCache();
        return true;
      } catch (e) {
        toastr.error("保存排序失败: " + e.message);
        return false;
      }
    }

    function openPromptEditor(promptKey, sourcePresetName, callback) {
      const p$ = parent$();
      const pDoc = parentWin().document;
      const loadedName = parentWin().TavernHelper.getLoadedPresetName();
      const targetPresetName = sourcePresetName || loadedName;

      let prompt = null;
      if (targetPresetName === loadedName) {
        const activeData = parentWin().TavernHelper.getPreset("in_use");
        prompt = findPromptByKey(activeData, promptKey);
      }
      if (!prompt) {
        const preset = getAllPresets()[targetPresetName];
        prompt = findPromptByKey(preset, promptKey);
      }
      if (!prompt) {
        toastr.error("未找到该条目");
        return;
      }

      let $overlay = p$(`#${EDITOR_ID}`);
      if (!$overlay.length) {
        $overlay = p$(`<div id="${EDITOR_ID}" class="pt-overlay" style="display:flex"></div>`);
        pDoc.body.appendChild($overlay[0]);
      } else $overlay.css("display", "flex");

      const identifierHtml = prompt.identifier
        ? `<div class="pt-editor-field"><label>标识符</label><input type="text" class="pt-editor-identifier" value="${escapeHtml(prompt.identifier)}" readonly></div>`
        : "";

      const $content = p$(`
        <div class="pt-editor-content">
          <div class="pt-editor-header"><button class="pt-editor-close" type="button">×</button></div>
          <div class="pt-editor-body">
            ${identifierHtml}
            <div class="pt-editor-field"><label>名称</label><input type="text" class="pt-editor-name" value="${escapeHtml(prompt.name || "")}"></div>
            <div class="pt-editor-field pt-editor-field-content"><label>内容</label><textarea class="pt-editor-textarea">${escapeHtml(prompt.content || "")}</textarea></div>
          </div>
          <div class="pt-editor-footer"><button class="pt-btn-save" type="button">保存</button></div>
        </div>
      `);

      $overlay.empty().append($content);
      applyFontSize();
      $content.find(".pt-editor-close").click(() => $overlay.hide());
      $content.find(".pt-btn-save").click(async () => {
        const newName = $content.find(".pt-editor-name").val().trim();
        const newContent = $content.find(".pt-editor-textarea").val();
        if (!newName) {
          toastr.warning("名称不能为空");
          return;
        }
        const success = await updatePromptInPreset(targetPresetName, promptKey, newName, newContent);
        if (success) {
          toastr.success("已保存");
          $overlay.hide();
          invalidateCache();
          if (typeof callback === "function") callback();
          else {
            // 编辑后保持滚动到编辑的条目位置
            // promptKey 用的是 identifier，不会因为改名而变
            if (!settings.quickMenuState) settings.quickMenuState = {};
            settings.quickMenuState[targetPresetName] = {
              ...(settings.quickMenuState[targetPresetName] || {}),
              anchorKey: promptKey,
            };
            renderQuickMenu();
          }
        }
      });
      $overlay.off("click.closeEditor").on("click.closeEditor", function (e) {
        if (e.target === this) $overlay.hide();
      });
    }

    // ========== 分组管理（在B界面内操作） ==========

    function createGroup(presetName) {
      const name = prompt("请输入分组名称:");
      if (!name) return;
      if (!settings.presetGroups[presetName]) settings.presetGroups[presetName] = [];
      settings.presetGroups[presetName].push({ name, items: [], collapsed: false });
      saveSettings();
      syncGroupsToPresetEntryGrouping(presetName);
    }

    // ========== Quick Menu 主渲染 ==========

    function updateGroupToggleBtn($group) {
      const total = $group.find(".pt-quick-toggle").length;
      const checked = $group.find(".pt-quick-toggle:checked").length;
      const $btn = $group.find(".pt-quick-group-toggle-all-btn");
      const $icon = $btn.find(".pt-quick-group-toggle-all");

      $icon.removeClass("fa-square fa-square-check fa-square-minus");
      $btn.removeClass("pt-all-checked pt-partial-checked pt-none-checked");

      if (total === 0 || checked === 0) {
        $icon.addClass("fa-square");
        $btn.addClass("pt-none-checked");
      } else if (checked === total) {
        $icon.addClass("fa-square-check");
        $btn.addClass("pt-all-checked");
      } else {
        $icon.addClass("fa-square-minus");
        $btn.addClass("pt-partial-checked");
      }
    }

    function updateAllQuickMenuIcons() {
      parent$()(`#${QUICK_MENU_ID} .pt-quick-group`).each(function () {
        updateGroupToggleBtn(parent$()(this));
      });
    }

    async function renderQuickMenu() {
      const p$ = parent$();
      const $menu = p$(`#${QUICK_MENU_ID}`);

      const loadedName = parentWin().TavernHelper.getLoadedPresetName();
      const activeData = parentWin().TavernHelper.getPreset("in_use");
      const loadedPresetData = getAllPresets()[loadedName] || activeData;

      const hiddenSet = new Set(settings.hiddenPrompts?.[loadedName] || []);

      // --- 顶部栏：左边工具按钮 + 右边预设选择器 ---
      $menu.html(`
        <div class="pt-quick-topbar">
          <div class="pt-quick-topbar-tools">
            <button class="pt-quick-show-hidden-btn pt-action-btn ${showHiddenItems ? 'active' : ''}" type="button" title="显示隐藏条目 (${hiddenSet.size})">
              <i class="fa-solid fa-eye-slash"></i>
              ${hiddenSet.size > 0 ? `<span class="pt-hidden-count">${hiddenSet.size}</span>` : ''}
            </button>
            <button class="pt-quick-font-minus pt-action-btn" type="button" title="缩小字号">A-</button>
            <button class="pt-quick-font-plus pt-action-btn" type="button" title="放大字号">A+</button>
          </div>
          <button class="pt-quick-preset-btn" type="button" title="切换预设">
            <i class="fa-solid fa-sliders"></i>
            <span class="pt-quick-preset-name">${escapeHtml(loadedName)}</span>
            <i class="fa-solid fa-chevron-down pt-quick-preset-arrow"></i>
          </button>
          <div class="pt-quick-preset-dropdown" style="display:none;"></div>
        </div>
        ${manageMode ? `<div class="pt-quick-manage-hint">
          <span>${manageSelected.size > 0 ? `已选${manageSelected.size}项，点击目标位置移动` : '选中条目后点击目标移动'}</span>
          <div>
            ${manageSelected.size > 0 ? '<button class="pt-quick-manage-cancel" type="button">取消选择</button>' : ''}
            <button class="pt-quick-manage-exit" type="button">退出管理</button>
          </div>
        </div>` : ''}
        <div class="pt-quick-menu-content"><span class="pt-quick-menu-placeholder">加载中...</span></div>
      `);

      const $content = $menu.find(".pt-quick-menu-content");

      if (!activeData) {
        $content.html('<span class="pt-quick-menu-placeholder">预设数据不可用</span>');
        return;
      }

      const allPrompts = getSelectablePrompts(activeData, true);
      const allKeys = allPrompts.map(p => getPromptKey(p)).filter(Boolean);

      // --- 分组（优先读取真实预设，其次回退 in_use；顺序仍按当前 in_use） ---
      const groups = getGroupsFromPresetEntryGrouping(loadedName, loadedPresetData, allKeys);
      const groupedKeySet = new Set();

      // 对每个分组的 items 按预设顺序排序
      const orderMap = getPresetOrderMap(activeData);
      groups.forEach(g => {
        if (Array.isArray(g.items)) {
          g.items = g.items.filter(k => orderMap.has(k)).sort((a, b) => orderMap.get(a) - orderMap.get(b));
          g.items.forEach(k => groupedKeySet.add(k));
        }
      });

      // 分组本身也按其第一个条目在预设中的位置排序
      groups.sort((a, b) => {
        const aFirst = (a.items || [])[0];
        const bFirst = (b.items || [])[0];
        const aIdx = aFirst ? (orderMap.get(aFirst) ?? Infinity) : Infinity;
        const bIdx = bFirst ? (orderMap.get(bFirst) ?? Infinity) : Infinity;
        return aIdx - bIdx;
      });

      let itemsHtml = "";

      const renderItem = (key, prompt) => {
        const isHidden = hiddenSet.has(key);
        if (isHidden && !showHiddenItems) return "";

        const isManageSelected = manageSelected.has(key);
        const isBuiltin = isBuiltinPrompt(prompt);
        const hiddenClass = isHidden ? "pt-quick-item-hidden" : "";
        const selectedClass = isManageSelected ? "pt-quick-item-manage-selected" : "";

        if (manageMode) {
          return `<div class="pt-quick-item ${hiddenClass} ${selectedClass}" data-prompt-key="${escapeHtml(key)}">
            <span class="pt-quick-item-name" data-prompt-key="${escapeHtml(key)}" data-preset-name="${escapeHtml(loadedName)}">${escapeHtml(prompt.name || prompt.identifier || "未命名")}</span>
            ${isBuiltin ? '<span class="pt-builtin-badge"><i class="fa-solid fa-cube"></i></span>' : ''}
            <button class="pt-quick-copy-btn" data-prompt-key="${escapeHtml(key)}" type="button" title="复制条目">
              <i class="fa-solid fa-copy"></i>
            </button>
            ${!isBuiltin ? `
            <button class="pt-quick-delete-btn" data-prompt-key="${escapeHtml(key)}" type="button" title="删除条目">
              <i class="fa-solid fa-trash"></i>
            </button>` : ""}
            <button class="pt-quick-hide-btn" data-prompt-key="${escapeHtml(key)}" type="button" title="${isHidden ? '恢复显示' : '隐藏'}">
              <i class="fa-solid ${isHidden ? 'fa-eye' : 'fa-eye-slash'}"></i>
            </button>
            <button class="pt-quick-select-btn ${isManageSelected ? 'active' : ''}" data-prompt-key="${escapeHtml(key)}" type="button" title="选中">
              <i class="fa-solid ${isManageSelected ? 'fa-square-check' : 'fa-square'}"></i>
            </button>
          </div>`;
        } else {
          return `<div class="pt-quick-item ${hiddenClass}" data-prompt-key="${escapeHtml(key)}">
            <span class="pt-quick-item-name" data-prompt-key="${escapeHtml(key)}" data-preset-name="${escapeHtml(loadedName)}">${escapeHtml(prompt.name || prompt.identifier || "未命名")}</span>
            ${isBuiltin ? '<span class="pt-builtin-badge"><i class="fa-solid fa-cube"></i></span>' : ''}
            <input type="checkbox" class="pt-quick-toggle" data-prompt-key="${escapeHtml(key)}" ${prompt.enabled ? "checked" : ""}/>
          </div>`;
        }
      };

      if (groups.length) {
        groups.forEach((group, index) => {
          let inner = "";
          (group.items || []).forEach(key => {
            const p = findPromptByKey(activeData, key);
            if (!p) return;
            inner += renderItem(key, p);
          });

          if (!inner && !showHiddenItems) return;

          itemsHtml += `
            <div class="pt-quick-group" data-preset-name="${escapeHtml(loadedName)}" data-group-index="${index}">
              <div class="pt-quick-group-header ${group.collapsed ? "collapsed" : ""}">
                <div class="pt-quick-group-title"><span>${escapeHtml(group.name)}</span></div>
                <div class="pt-quick-group-actions">
                  ${!manageMode ? '<span class="pt-quick-group-toggle-all-btn" title="全部开启/关闭"><i class="fa-regular fa-square pt-quick-group-toggle-all"></i></span>' : ''}
                  <i class="fa-solid fa-chevron-down ${group.collapsed ? "fa-rotate-270" : ""}"></i>
                </div>
              </div>
              <div class="pt-quick-group-body ${group.collapsed ? "collapsed" : ""}">${inner}</div>
            </div>
          `;
        });

        const ungroupedKeys = allKeys.filter(k => !groupedKeySet.has(k));
        let ungroupedInner = "";
        ungroupedKeys.forEach(key => {
          const p = findPromptByKey(activeData, key);
          if (!p) return;
          ungroupedInner += renderItem(key, p);
        });

        if (ungroupedInner) {
          itemsHtml += `<div class="pt-quick-divider">未分组</div>${ungroupedInner}`;
        }
      } else {
        allPrompts.forEach(prompt => {
          const key = getPromptKey(prompt);
          if (!key) return;
          itemsHtml += renderItem(key, prompt);
        });
      }

      $content.html(itemsHtml || '<span class="pt-quick-menu-placeholder">暂无条目</span>');
      applyFontSize();
      if (!manageMode) updateAllQuickMenuIcons();

      // 恢复滚动
      const st = settings.quickMenuState?.[loadedName];
      if (st) {
        const anchorKey = st.anchorKey;
        if (anchorKey) {
          const $anchor = $content.find(`.pt-quick-item-name[data-prompt-key="${String(anchorKey).replace(/"/g, '\\"')}"]`).first();
          if ($anchor.length) {
            $anchor[0].scrollIntoView({ block: "center" });
          } else if (Number.isFinite(st.scrollTop)) {
            $content.scrollTop(st.scrollTop);
          }
        } else if (Number.isFinite(st.scrollTop)) {
          $content.scrollTop(st.scrollTop);
        }
      }

      $content.off("scroll.ptQuick").on("scroll.ptQuick", () => {
        if (!settings.quickMenuState) settings.quickMenuState = {};
        const prev = settings.quickMenuState[loadedName] || {};
        settings.quickMenuState[loadedName] = { ...prev, scrollTop: $content.scrollTop() };
        saveSettings();
      });
    }

    // ========== 事件绑定 ==========

    function bindEvents() {
      const p$ = parent$();
      const $body = p$("body", parentWin().document);
      const $quickOverlay = p$(`.${QUICK_OVER_ID}`);

      $body.off(".ptEvent");
      $quickOverlay.off(".ptEvent");

      // --- 关闭 ---
      $quickOverlay.on("click.ptEvent touchend.ptEvent", function (e) {
        if (e.target === this) {
          manageMode = false;
          manageSelected = new Set();
          showHiddenItems = false;
          saveSettings();
          p$(this).hide();
        }
      });

      // --- 预设下拉 ---
      $body.on("click.ptEvent", `#${QUICK_MENU_ID} .pt-quick-preset-btn`, function (e) {
        e.preventDefault();
        e.stopPropagation();
        const $dropdown = p$(`#${QUICK_MENU_ID} .pt-quick-preset-dropdown`);
        if ($dropdown.is(":visible")) {
          $dropdown.hide();
          return;
        }
        invalidateCache();
        const allPresets = getAllPresets();
        const loadedName = parentWin().TavernHelper.getLoadedPresetName();
        let html = "";
        for (const name in allPresets) {
          if (name === "in_use") continue;
          const isCurrent = name === loadedName;
          html += `<div class="pt-quick-preset-dropdown-item ${isCurrent ? 'pt-current' : ''}" data-preset-name="${escapeHtml(name)}">${escapeHtml(name)}</div>`;
        }
        $dropdown.html(html || "<div style='padding:10px;text-align:center;'>无预设</div>").show();
      });

      $body.on("click.ptEvent", `#${QUICK_MENU_ID} .pt-quick-preset-dropdown-item`, async function (e) {
        e.preventDefault();
        e.stopPropagation();
        const name = p$(this).data("preset-name");
        p$(`#${QUICK_MENU_ID} .pt-quick-preset-dropdown`).hide();
        const switched = await switchPreset(name);
        if (switched) {
          manageMode = false;
          manageSelected = new Set();
          await renderQuickMenu();
        }
      });

      $body.on("click.ptEvent", function (e) {
        if (!p$(e.target).closest(".pt-quick-preset-btn, .pt-quick-preset-dropdown").length) {
          p$(`#${QUICK_MENU_ID} .pt-quick-preset-dropdown`).hide();
        }
      });

      // --- 字号 ---
      $body.on("click.ptEvent", `#${QUICK_MENU_ID} .pt-quick-font-minus`, (e) => {
        e.preventDefault();
        e.stopPropagation();
        changeFontSize(-1);
      });

      $body.on("click.ptEvent", `#${QUICK_MENU_ID} .pt-quick-font-plus`, (e) => {
        e.preventDefault();
        e.stopPropagation();
        changeFontSize(1);
      });

      // --- 显示隐藏条目 ---
      $body.on("click.ptEvent", `#${QUICK_MENU_ID} .pt-quick-show-hidden-btn`, async function (e) {
        e.preventDefault();
        e.stopPropagation();
        showHiddenItems = !showHiddenItems;
        await renderQuickMenu();
      });

      // --- 管理模式：取消选择 ---
      $body.on("click.ptEvent", `#${QUICK_MENU_ID} .pt-quick-manage-cancel`, async function (e) {
        e.preventDefault();
        e.stopPropagation();
        manageSelected = new Set();
        await renderQuickMenu();
      });

      // --- 管理模式：退出 ---
      $body.on("click.ptEvent", `#${QUICK_MENU_ID} .pt-quick-manage-exit`, async function (e) {
        e.preventDefault();
        e.stopPropagation();
        manageMode = false;
        manageSelected = new Set();
        await renderQuickMenu();
      });

      // --- 管理模式：选中按钮 ---
      $body.on("click.ptEvent", `#${QUICK_MENU_ID} .pt-quick-select-btn`, async function (e) {
        e.preventDefault();
        e.stopPropagation();
        const $content = p$(`#${QUICK_MENU_ID} .pt-quick-menu-content`);
        const savedScroll = $content.length ? $content.scrollTop() : 0;
        const key = p$(this).data("prompt-key");
        if (manageSelected.has(key)) manageSelected.delete(key);
        else manageSelected.add(key);
        await renderQuickMenu();
        const $newContent = p$(`#${QUICK_MENU_ID} .pt-quick-menu-content`);
        if ($newContent.length) $newContent.scrollTop(savedScroll);
      });

      // --- 管理模式：复制条目 ---
      $body.on("click.ptEvent", `#${QUICK_MENU_ID} .pt-quick-copy-btn`, async function (e) {
        e.preventDefault();
        e.stopPropagation();

        const $content = p$(`#${QUICK_MENU_ID} .pt-quick-menu-content`);
        const savedScroll = $content.length ? $content.scrollTop() : 0;

        const key = p$(this).data("prompt-key");
        const loadedName = parentWin().TavernHelper.getLoadedPresetName();

        const result = await duplicatePromptInPreset(loadedName, key);
        if (result) {
          toastr.success("已复制条目");
          if (!settings.quickMenuState) settings.quickMenuState = {};
          settings.quickMenuState[loadedName] = {
            ...(settings.quickMenuState[loadedName] || {}),
            anchorKey: typeof result === "string" ? result : key,
            scrollTop: savedScroll,
          };
          saveSettings();
          await renderQuickMenu();

          const $newContent = p$(`#${QUICK_MENU_ID} .pt-quick-menu-content`);
          if ($newContent.length) $newContent.scrollTop(savedScroll);
        }
      });

      // --- 管理模式：删除条目 ---
      $body.on("click.ptEvent", `#${QUICK_MENU_ID} .pt-quick-delete-btn`, async function (e) {
        e.preventDefault();
        e.stopPropagation();

        const key = p$(this).data("prompt-key");
        const loadedName = parentWin().TavernHelper.getLoadedPresetName();
        const activeData = parentWin().TavernHelper.getPreset("in_use");
        const prompt = findPromptByKey(activeData, key);

        if (!prompt) {
          toastr.error("未找到该条目");
          return;
        }

        const name = prompt.name || prompt.identifier || "未命名";
        const ok = window.confirm(`确定删除条目「${name}」吗？此操作不可撤销。`);
        if (!ok) return;

        const $content = p$(`#${QUICK_MENU_ID} .pt-quick-menu-content`);
        const savedScroll = $content.length ? $content.scrollTop() : 0;

        const success = await deletePromptFromPreset(loadedName, key);
        if (success) {
          toastr.success("已删除条目");
          await renderQuickMenu();

          const $newContent = p$(`#${QUICK_MENU_ID} .pt-quick-menu-content`);
          if ($newContent.length) $newContent.scrollTop(savedScroll);
        }
      });

      // --- 管理模式：隐藏/恢复 ---
      $body.on("click.ptEvent", `#${QUICK_MENU_ID} .pt-quick-hide-btn`, async function (e) {
        e.preventDefault();
        e.stopPropagation();
        const key = p$(this).data("prompt-key");
        const loadedName = parentWin().TavernHelper.getLoadedPresetName();
        if (!settings.hiddenPrompts) settings.hiddenPrompts = {};
        if (!settings.hiddenPrompts[loadedName]) settings.hiddenPrompts[loadedName] = [];

        // 保存当前滚动位置
        const $content = p$(`#${QUICK_MENU_ID} .pt-quick-menu-content`);
        const savedScroll = $content.length ? $content.scrollTop() : 0;

        const idx = settings.hiddenPrompts[loadedName].indexOf(key);
        if (idx >= 0) {
          settings.hiddenPrompts[loadedName].splice(idx, 1);
          if (!settings.hiddenPrompts[loadedName].length) delete settings.hiddenPrompts[loadedName];
          toastr.info("已恢复显示");
        } else {
          settings.hiddenPrompts[loadedName].push(key);
          toastr.info("已隐藏");
        }
        saveSettings();
        await renderQuickMenu();

        // 恢复滚动位置
        const $newContent = p$(`#${QUICK_MENU_ID} .pt-quick-menu-content`);
        if ($newContent.length) $newContent.scrollTop(savedScroll);
      });

      // --- 管理模式：点击条目移动 ---
      $body.on("click.ptEvent", `#${QUICK_MENU_ID} .pt-quick-item`, async function (e) {
        if (!manageMode) return;
        if (p$(e.target).closest(".pt-quick-copy-btn, .pt-quick-delete-btn, .pt-quick-hide-btn, .pt-quick-select-btn, .pt-quick-item-name").length) return;
        if (manageSelected.size === 0) return;

        e.preventDefault();
        e.stopPropagation();

        const targetKey = p$(this).data("prompt-key");
        if (manageSelected.has(targetKey)) return;

        const loadedName = parentWin().TavernHelper.getLoadedPresetName();
        const activeData = parentWin().TavernHelper.getPreset("in_use");
        const allPrompts = getSelectablePrompts(activeData, true);
        const allKeys = allPrompts.map(p => getPromptKey(p)).filter(Boolean);

        const newOrder = [];
        allKeys.forEach(k => {
          if (manageSelected.has(k)) return;
          newOrder.push(k);
          if (k === targetKey) {
            manageSelected.forEach(sk => {
              if (allKeys.includes(sk)) newOrder.push(sk);
            });
          }
        });

        const success = await reorderPromptsInPreset(loadedName, newOrder);
        if (success) {
          toastr.success(`已移动 ${manageSelected.size} 项`);
          if (navigator.vibrate) navigator.vibrate(50);
        }

        const $contentBeforeMove = p$(`#${QUICK_MENU_ID} .pt-quick-menu-content`);
        const savedScrollMove = $contentBeforeMove.length ? $contentBeforeMove.scrollTop() : 0;
        manageSelected = new Set();
        invalidateCache();
        await renderQuickMenu();
        const $contentAfterMove = p$(`#${QUICK_MENU_ID} .pt-quick-menu-content`);
        if ($contentAfterMove.length) $contentAfterMove.scrollTop(savedScrollMove);
      });

      // --- 开关切换 ---
      $body.on("change.ptEvent", `#${QUICK_MENU_ID} .pt-quick-toggle`, async function () {
        const promptKey = p$(this).data("prompt-key"),
          isEnabled = p$(this).is(":checked");
        $body.find(`.pt-quick-toggle[data-prompt-key="${promptKey}"]`).prop("checked", isEnabled);
        const $group = p$(this).closest(".pt-quick-group");
        if ($group.length) updateGroupToggleBtn($group);
        await togglePromptState(promptKey, isEnabled);
      });

      // --- 条目名点击编辑 ---
      $body.on("click.ptEvent", `#${QUICK_MENU_ID} .pt-quick-item-name`, function (e) {
        e.stopPropagation();
        if (manageMode) return; // 管理模式下不弹编辑器
        const promptKey = p$(this).data("prompt-key"),
          presetName = p$(this).data("preset-name");

        const $content = p$(`#${QUICK_MENU_ID} .pt-quick-menu-content`);
        if (!settings.quickMenuState) settings.quickMenuState = {};
        settings.quickMenuState[presetName] = {
          scrollTop: $content.length ? $content.scrollTop() : 0,
          anchorKey: promptKey,
        };
        saveSettings();

        openPromptEditor(promptKey, presetName);
      });

      // --- 分组折叠 ---
      $body.on("click.ptEvent", `#${QUICK_MENU_ID} .pt-quick-group-header`, function (e) {
        if (p$(e.target).closest(".pt-quick-group-toggle-all-btn").length) return;
        const $group = p$(this).closest(".pt-quick-group");
        const presetName = $group.data("preset-name");
        p$(this).toggleClass("collapsed").find(".fa-chevron-down").toggleClass("fa-rotate-270");
        p$(this).next(".pt-quick-group-body").toggleClass("collapsed");
        const groupName = p$(this).find(".pt-quick-group-title span").text().trim();
        const isCollapsed = p$(this).hasClass("collapsed");
        if (groupName) {
          // 同时保存到 groupCollapseState 和 presetGroups
          if (!settings.groupCollapseState) settings.groupCollapseState = {};
          if (!settings.groupCollapseState[presetName]) settings.groupCollapseState[presetName] = {};
          settings.groupCollapseState[presetName][groupName] = isCollapsed;

          // 同步到 presetGroups
          if (Array.isArray(settings.presetGroups?.[presetName])) {
            const g = settings.presetGroups[presetName].find(x => String(x?.name ?? "").trim() === groupName);
            if (g) g.collapsed = isCollapsed;
          }

          saveSettings();
        }
      });

      // --- 分组全选 ---
      $body.on("click.ptEvent", `#${QUICK_MENU_ID} .pt-quick-group-toggle-all-btn`, async function (e) {
        e.stopPropagation();
        const $group = p$(this).closest(".pt-quick-group");
        const $inputs = $group.find(".pt-quick-toggle");
        if (!$inputs.length) return;

        const checkedCount = $inputs.filter(":checked").length;
        const newState = checkedCount === 0;

        $inputs.prop("checked", newState);
        updateGroupToggleBtn($group);

        const keys = [];
        $inputs.each(function () {
          keys.push(p$(this).data("prompt-key"));
        });
        toggleMultiplePrompts(keys, newState);
        toastr.success(newState ? "已全部开启" : "已全部关闭");
      });

      // --- 左滑条目进入管理模式 ---
      (function initQuickMenuSwipe() {
        const SWIPE_THRESHOLD = 60;
        let swipeStartX = 0;
        let swipeStartY = 0;
        let swipeTriggered = false;
        let swipeTarget = null;

        $body.on("touchstart.ptSwipe", `#${QUICK_MENU_ID} .pt-quick-item`, function (e) {
          if (manageMode) return;
          const t = e.originalEvent.touches[0];
          swipeStartX = t.clientX;
          swipeStartY = t.clientY;
          swipeTriggered = false;
          swipeTarget = p$(this);
        });

        $body.on("touchmove.ptSwipe", `#${QUICK_MENU_ID} .pt-quick-item`, function (e) {
          if (manageMode || swipeTriggered || !swipeTarget) return;
          const t = e.originalEvent.touches[0];
          const dx = swipeStartX - t.clientX;
          const dy = Math.abs(t.clientY - swipeStartY);
          if (dx > SWIPE_THRESHOLD && dy < 40) {
            swipeTriggered = true;
            manageMode = true;
            const key = swipeTarget.data("prompt-key");
            if (key) manageSelected.add(key);
            if (navigator.vibrate) navigator.vibrate(30);
            renderQuickMenu();
          }
        });

        $body.on("touchend.ptSwipe", `#${QUICK_MENU_ID} .pt-quick-item`, function () {
          swipeTarget = null;
        });
      })();
    }

    // ========== 初始化 ==========

    async function init() {
      if (isInitialized) return;
      const pDoc = parentWin().document;
      const p$ = parent$();

      await ensureDirectoryExists();
      await loadSettingsFromFile();

      const oldStyle = pDoc.getElementById(STYLE_ID);
      if (oldStyle) oldStyle.remove();

      const styles = `<style id="${STYLE_ID}">
.preset-tagger-quick-overlay, #preset-tagger-quick-menu, #preset-tagger-editor {
  --pt-bg: color-mix(in srgb, var(--SmartThemeBlurTintColor, #202025) 92%, transparent);
  --pt-text-color: var(--SmartThemeBodyColor, #fff);
  --pt-text-color-light: color-mix(in srgb, var(--SmartThemeBodyColor, #fff) 60%, transparent);
  --pt-border-color: color-mix(in srgb, var(--SmartThemeBodyColor, #fff) 15%, transparent);
  --pt-item-bg: color-mix(in srgb, var(--SmartThemeBodyColor, #fff) 5%, transparent);
  --pt-item-hover-bg: color-mix(in srgb, var(--SmartThemeBodyColor, #fff) 10%, transparent);
  --pt-item-selected-bg: color-mix(in srgb, var(--SmartThemeHyperLinkColor, #4a69bd) 25%, transparent);
  --pt-accent: var(--SmartThemeQuoteColor, var(--SmartThemeHyperLinkColor, #4a69bd));
  --pt-header-bg: color-mix(in srgb, var(--SmartThemeBodyColor, #fff) 8%, transparent);
}
.preset-tagger-quick-overlay, .pt-overlay { display:none; position:fixed; top:0; left:0; width:100%; height:100vh; background:rgba(0,0,0,0.5); z-index:10001; align-items:center; justify-content:center; }
#preset-tagger-quick-menu { background:var(--pt-bg); backdrop-filter:blur(16px); border:1px solid var(--pt-border-color); border-radius:12px; z-index:10002; width:360px; max-width:85vw; max-height:80vh; display:flex; flex-direction:column; color:var(--pt-text-color); font-size:14px; }
.pt-quick-topbar { padding:8px 10px; border-bottom:1px solid var(--pt-border-color); display:flex; align-items:center; gap:6px; position:relative; }
.pt-quick-preset-btn { flex:1; display:flex; align-items:center; gap:6px; padding:6px 8px; border-radius:8px; border:1px solid var(--pt-border-color); background:var(--pt-header-bg); color:var(--pt-text-color); cursor:pointer; min-width:0; }
.pt-quick-preset-btn:hover { background:var(--pt-item-hover-bg); border-color:var(--pt-accent); }
.pt-quick-preset-name { flex:1; text-align:left; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
.pt-quick-preset-arrow { color:var(--pt-text-color-light); transition:transform 0.2s; flex-shrink:0; }
.pt-quick-preset-dropdown { max-height:40vh; overflow-y:auto; border:1px solid var(--pt-border-color); border-radius:8px; background:var(--pt-bg); backdrop-filter:blur(16px); position:absolute; top:100%; left:0; right:0; z-index:10; margin-top:2px; }
.pt-quick-preset-dropdown-item { padding:10px 12px; cursor:pointer; border-bottom:1px solid var(--pt-border-color); transition:background 0.15s; }
.pt-quick-preset-dropdown-item:hover { background:var(--pt-item-hover-bg); }
.pt-quick-preset-dropdown-item:last-child { border-bottom:none; }
.pt-quick-preset-dropdown-item.pt-current { background:var(--pt-item-selected-bg); font-weight:600; border-left:3px solid var(--pt-accent); }
.pt-quick-topbar-tools { display:flex; gap:4px; flex-shrink:0; }
.pt-quick-manage-hint { padding:6px 10px; background:var(--pt-accent); color:#fff; font-size:0.85em; display:flex; align-items:center; justify-content:space-between; gap:8px; }
.pt-quick-manage-cancel { padding:2px 10px; border:1px solid rgba(255,255,255,0.5); border-radius:4px; background:transparent; color:#fff; cursor:pointer; font-size:0.8em; }
.pt-quick-manage-cancel:hover { background:rgba(255,255,255,0.15); }
.pt-quick-manage-exit { padding:2px 10px; border:1px solid rgba(255,255,255,0.5); border-radius:4px; background:transparent; color:#fff; cursor:pointer; font-size:0.8em; }
.pt-quick-manage-exit:hover { background:rgba(255,255,255,0.15); }
.pt-quick-menu-content { padding:15px; overflow-y:auto; flex-grow:1; }
.pt-quick-group { margin-bottom:10px; border:1px solid var(--pt-border-color); border-radius:10px; overflow:hidden; background:color-mix(in srgb, var(--SmartThemeBodyColor, #fff) 3%, transparent); }
.pt-quick-group-header { padding:10px 12px; background:var(--pt-header-bg); border-bottom:1px solid var(--pt-border-color); font-weight:600; display:flex; justify-content:space-between; align-items:center; cursor:pointer; }
.pt-quick-group-header.collapsed { border-radius:8px; }
.pt-quick-group-title { display:flex; align-items:center; flex-grow:1; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
.pt-quick-group-actions { display:flex; align-items:center; gap:10px; }
.pt-quick-group-toggle-all-btn { display:inline-flex; align-items:center; justify-content:center; width:24px; height:24px; border-radius:4px; border:1px solid var(--pt-border-color); background:transparent; cursor:pointer; transition:all 0.15s; }
.pt-quick-group-toggle-all-btn:hover { border-color:var(--pt-accent); background:var(--pt-item-hover-bg); }
.pt-quick-group-toggle-all-btn .pt-quick-group-toggle-all { font-size:14px; color:var(--pt-text-color-light); }
.pt-quick-group-toggle-all-btn:hover .pt-quick-group-toggle-all { color:var(--pt-accent); }
.pt-quick-group-toggle-all-btn.pt-all-checked { background:var(--pt-accent); border-color:var(--pt-accent); }
.pt-quick-group-toggle-all-btn.pt-all-checked .pt-quick-group-toggle-all { color:#fff; }
.pt-quick-group-toggle-all-btn.pt-partial-checked { background:color-mix(in srgb, var(--pt-accent) 30%, transparent); border-color:var(--pt-accent); }
.pt-quick-group-toggle-all-btn.pt-partial-checked .pt-quick-group-toggle-all { color:var(--pt-accent); }
.pt-quick-group-body { padding:8px; }
.pt-quick-group-body.collapsed { display:none; }
.pt-quick-item { display:flex; align-items:center; justify-content:space-between; padding:8px 10px; margin-bottom:6px; background:var(--pt-item-bg); border-radius:6px; transition:background 0.2s; }
.pt-quick-item:hover { background:var(--pt-item-hover-bg); }
.pt-quick-item:last-child { margin-bottom:0; }
.pt-quick-item-name { flex-grow:1; cursor:pointer; margin-right:10px; transition:color 0.2s; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
.pt-quick-item-name:hover { color:var(--pt-accent); }
.pt-quick-divider { font-size:0.85em; color:var(--pt-text-color-light); margin:12px 0 8px; font-weight:600; text-transform:uppercase; letter-spacing:1px; }
.pt-quick-menu-placeholder { color:var(--pt-text-color-light); text-align:center; padding:20px; display:block; }
.pt-quick-item-manage-selected { background:color-mix(in srgb, var(--SmartThemeBodyColor, #fff) 20%, transparent) !important; color:var(--pt-text-color); }
.pt-quick-item-manage-selected .pt-quick-item-name { color:#fff; }
.pt-quick-item-manage-selected .pt-builtin-badge { color:var(--pt-text-color-light); }
.pt-quick-item-hidden { opacity:0.4; }
.pt-quick-copy-btn, .pt-quick-delete-btn, .pt-quick-hide-btn, .pt-quick-select-btn { background:none; border:1px solid var(--pt-border-color); color:var(--pt-text-color-light); width:26px; height:26px; border-radius:4px; cursor:pointer; display:flex; align-items:center; justify-content:center; font-size:12px; margin-left:4px; transition:all 0.15s; flex-shrink:0; }
.pt-quick-copy-btn:hover { color:#6cb6ff; border-color:#6cb6ff; }
.pt-quick-delete-btn:hover { color:#ff6b6b; border-color:#ff6b6b; }
.pt-quick-hide-btn:hover { color:#ff6b6b; border-color:#ff6b6b; }
.pt-quick-select-btn.active { background:var(--pt-accent); color:#fff; border-color:var(--pt-accent); }
.pt-hidden-count { font-size:0.7em; margin-left:2px; background:rgba(255,107,107,0.8); color:#fff; border-radius:8px; padding:0 4px; min-width:14px; text-align:center; line-height:1.4; }
.pt-action-btn { min-width:28px; height:28px; border-radius:4px; border:1px solid var(--pt-border-color); background:transparent; color:var(--pt-text-color-light); cursor:pointer; display:flex; align-items:center; justify-content:center; transition:all 0.2s ease; font-size:13px; padding:0 6px; }
.pt-action-btn:hover { background:var(--pt-item-hover-bg); border-color:var(--pt-accent); color:var(--pt-accent); }
.pt-action-btn.active { background:var(--pt-accent); color:#fff; border-color:var(--pt-accent); }
.pt-builtin-badge { color:var(--pt-text-color-light); font-size:11px; margin-right:6px; flex-shrink:0; }
.pt-quick-toggle { width:36px; height:20px; appearance:none; -webkit-appearance:none; background:var(--pt-border-color); border-radius:10px; position:relative; cursor:pointer; transition:background 0.2s; flex-shrink:0; }
.pt-quick-toggle:checked { background:var(--pt-accent); }
.pt-quick-toggle::before { content:''; position:absolute; width:16px; height:16px; border-radius:50%; background:#fff; top:2px; left:2px; transition:transform 0.2s; }
.pt-quick-toggle:checked::before { transform:translateX(16px); }
#preset-tagger-editor { z-index:10003; }
.pt-editor-content { background:var(--pt-bg); backdrop-filter:blur(16px); border:1px solid var(--pt-border-color); border-radius:12px; width:500px; max-width:90vw; max-height:85vh; display:flex; flex-direction:column; color:var(--pt-text-color); }
.pt-editor-header { display:flex; justify-content:flex-end; padding:8px 12px; border-bottom:1px solid var(--pt-border-color); }
.pt-editor-close { background:none; border:none; color:var(--pt-text-color-light); font-size:20px; cursor:pointer; width:30px; height:30px; display:flex; align-items:center; justify-content:center; border-radius:6px; }
.pt-editor-close:hover { background:var(--pt-item-hover-bg); color:var(--pt-text-color); }
.pt-editor-body { padding:16px; overflow-y:auto; flex-grow:1; }
.pt-editor-field { margin-bottom:12px; }
.pt-editor-field label { display:block; font-size:0.85em; color:var(--pt-text-color-light); margin-bottom:4px; }
.pt-editor-field input, .pt-editor-field textarea { width:100%; padding:8px 10px; border:1px solid var(--pt-border-color); border-radius:6px; background:var(--pt-item-bg); color:var(--pt-text-color); font-size:inherit; box-sizing:border-box; }
.pt-editor-field input:focus, .pt-editor-field textarea:focus { outline:none; border-color:var(--pt-accent); }
.pt-editor-field-content { flex-grow:1; display:flex; flex-direction:column; }
.pt-editor-textarea { min-height:200px; resize:vertical; font-family:monospace; line-height:1.5; }
.pt-editor-footer { padding:12px 16px; border-top:1px solid var(--pt-border-color); display:flex; justify-content:flex-end; }
.pt-btn-save { padding:8px 24px; background:var(--pt-accent); color:#fff; border:none; border-radius:6px; cursor:pointer; font-size:14px; transition:opacity 0.2s; }
.pt-btn-save:hover { opacity:0.85; }
</style>`;

      const $head = p$("head", pDoc);
      $head.append(styles);

      // 创建 Quick Menu DOM
      let $quickOverlay = p$(`.${QUICK_OVER_ID}`);
      if (!$quickOverlay.length) {
        $quickOverlay = p$(`<div class="${QUICK_OVER_ID}" style="display:none;"></div>`);
        const $quickMenu = p$(`<div id="${QUICK_MENU_ID}"></div>`);
        $quickOverlay.append($quickMenu);
        pDoc.body.appendChild($quickOverlay[0]);
      }

      bindEvents();
      log("PresetTagger 初始化完成");
    }

    function openQuickMenu() {
      const p$ = parent$();
      const $overlay = p$(`.${QUICK_OVER_ID}`);
      $overlay.css("display", "flex");
      invalidateCache();
      renderQuickMenu();
    }

    return {
      init,
      openQuickMenu,
      renderQuickMenu,
      invalidateCache,
      getPromptKey,
      findPromptByKey,
      getSelectablePrompts,
      isBuiltinPrompt,
      escapeHtml,
      settings: () => settings,
      saveSettings,
    };
  })();

  // =========================================================
  // Module 2: Message Range + Hidden floors listing
  // =========================================================
  const MessageRange = (() => {
    const OVERLAY_ID = "msg-range-overlay";

    function showRange(start, end) {
      const ctx = getContext();
      if (!ctx?.chat || !ctx?.addOneMessage) {
        toastr.error("API不可用");
        return;
      }
      const maxIndex = ctx.chat.length - 1;
      if (start < 0 || start > end || end > maxIndex) {
        toastr.error("无效的区间范围");
        return;
      }
      parent$()("#chat").children().remove();
      for (let i = start; i <= end; i++) ctx.addOneMessage(ctx.chat[i], { forceId: i });
      toastr.success(`显示 ${start}-${end} 楼`);
    }

    function resetToDefault() {
      const ctx = getContext();
      if (!ctx?.reloadCurrentChat) {
        toastr.error("API不可用");
        return;
      }
      ctx.reloadCurrentChat();
      toastr.info("已恢复默认显示");
    }

    function formatAsRanges(nums) {
      const arr = (Array.isArray(nums) ? nums : [])
        .map((n) => Number(n))
        .filter((n) => Number.isInteger(n))
        .sort((a, b) => a - b);

      const out = [];
      let s = null;
      let p = null;

      for (const n of arr) {
        if (s === null) {
          s = n;
          p = n;
          continue;
        }
        if (n === p + 1) {
          p = n;
          continue;
        }
        out.push(s === p ? `${s}` : `${s}-${p}`);
        s = n;
        p = n;
      }
      if (s !== null) out.push(s === p ? `${s}` : `${s}-${p}`);
      return out;
    }

    async function collectHiddenFloors() {
      const ctx = getContext();
      if (!Array.isArray(ctx?.chat)) return [];

      const maxIndex = ctx.chat.length - 1;
      if (maxIndex < 0) return [];

      const hidden = [];
      const assistantNoteType = ctx.system_message_types?.ASSISTANT_NOTE;

      for (let i = 0; i < ctx.chat.length; i++) {
        const msg = ctx.chat[i];
        if (!msg || typeof msg !== "object") continue;
        if (msg.is_system !== true) continue;
        if (assistantNoteType && msg.extra?.type === assistantNoteType) continue;
        hidden.push(i);
      }

      return Array.from(new Set(hidden)).sort((a, b) => a - b);
    }

    function ensureResultBox($overlay) {
      const p$ = parent$();
      let $box = $overlay.find(".msg-hidden-result");
      if ($box.length) return $box;

      $box = p$(`
        <div class="msg-hidden-result" style="
          margin-top:10px;
          padding:10px 12px;
          border:1px solid var(--SmartThemeBorderColor, rgba(255,255,255,0.15));
          border-radius:8px;
          background: var(--SmartThemeBlurTintColor, rgba(255,255,255,0.05));
          color: var(--SmartThemeBodyColor, inherit);
          font-size: 0.95em;
          line-height: 1.4;
          max-height: 160px;
          overflow: auto;
          white-space: pre-wrap;
          word-break: break-word;
        "></div>
      `);

      const $btnRow = $overlay.find(".msg-range-buttons").last();
      if ($btnRow.length) $btnRow.after($box);
      else $overlay.find(".msg-range-content").append($box);

      return $box;
    }

    async function renderHiddenFloors($overlay) {
      const $box = ensureResultBox($overlay);
      $box.text("正在读取隐藏楼层...");

      const hidden = await collectHiddenFloors();

      const ctx = getContext();
      const total = Array.isArray(ctx?.chat) ? ctx.chat.length : null;

      if (!hidden.length) {
        const suffix = total !== null ? `（共 ${total} 楼）` : "";
        $box.text(`当前没有隐藏楼层${suffix}`);
        return;
      }

      const rangesText = formatAsRanges(hidden).join(", ");
      const header =
        total !== null
          ? `当前隐藏楼层：${hidden.length} 楼 / 总 ${total} 楼`
          : `当前隐藏楼层：${hidden.length} 楼`;

      $box.text(`${header}\n${rangesText}`);
    }

    function openRangeDialog() {
      const p$ = parent$();
      const pDoc = parentWin().document;
      const ctx = getContext();
      if (!ctx?.chat) {
        toastr.error("无法获取聊天数据");
        return;
      }

      let $overlay = p$(`#${OVERLAY_ID}`);
      if (!$overlay.length) {
        $overlay = p$(`<div id="${OVERLAY_ID}"></div>`);
        pDoc.body.appendChild($overlay[0]);
      }

      const maxIndex = ctx.chat.length - 1;
      $overlay
        .html(`
          <div class="msg-range-content" style="
            background: var(--SmartThemeBlurTintColor);
            border: 1px solid var(--SmartThemeBorderColor);
            border-radius: 12px;
            width: 320px;
            max-width: 90vw;
            padding: 20px;
            color: var(--SmartThemeBodyColor);
            backdrop-filter: blur(var(--SmartThemeBlurStrength));
          ">
            <h5 style="margin:0 0 15px; text-align:center; font-weight:500;">
              <i class="fa-solid fa-eye"></i> 显示区间消息
            </h5>
            <p style="margin:0 0 12px; font-size:0.9em; color:var(--SmartThemeBodyColor); opacity:0.8; text-align:center;">
              输入区间范围 (0-${maxIndex})
            </p>
            <input type="text" class="msg-range-input" placeholder="例如: 5-20" autocomplete="off" style="
              width:100%;
              padding:12px;
              border-radius:8px;
              border:1px solid var(--SmartThemeBorderColor);
              background: rgba(0,0,0,0.08);
              color: var(--SmartThemeBodyColor);
              font-size:16px;
              text-align:center;
              margin-bottom:15px;
              box-sizing:border-box;
            ">
            <div class="msg-range-buttons" style="display:flex; gap:10px;">
              <button class="msg-range-btn-reset" type="button" style="flex:1; padding:10px; border-radius:8px; border:1px solid var(--SmartThemeBorderColor); background:rgba(0,0,0,0.08); color:var(--SmartThemeBodyColor);">恢复默认</button>
              <button class="msg-range-btn-confirm" type="button" style="flex:1; padding:10px; border-radius:8px; border:none; background:#4a69bd; color:#fff;">确定</button>
            </div>
            <div class="msg-range-buttons" style="display:flex; gap:10px; margin-top:10px;">
              <button class="msg-range-btn-hidden" type="button" style="flex:1; padding:10px; border-radius:8px; border:1px solid var(--SmartThemeBorderColor); background:rgba(74,105,189,0.12); color:var(--SmartThemeBodyColor);">查看隐藏楼层</button>
            </div>
            <div class="msg-range-info" style="margin-top:12px; font-size:0.85em; opacity:0.8; text-align:center;">
              共 ${ctx.chat.length} 条消息
            </div>
          </div>
        `)
        .css("display", "flex")
        .css("position", "fixed")
        .css("top", "0")
        .css("left", "0")
        .css("width", "100%")
        .css("height", "100vh")
        .css("background", "rgba(0,0,0,0.5)")
        .css("z-index", "10001")
        .css("align-items", "center")
        .css("justify-content", "center");

      const $input = $overlay.find(".msg-range-input");
      setTimeout(() => $input.focus(), 100);

      $overlay.off("click.range").on("click.range", function (e) {
        if (e.target === this) $overlay.hide();
      });

      $overlay
        .find(".msg-range-btn-confirm")
        .off("click")
        .on("click", function () {
          const val = $input.val().trim();
          const match = val.match(/^(\d+)\s*[-~到]\s*(\d+)$/);
          if (!match) {
            toastr.warning("格式错误，请输入如: 5-20");
            return;
          }
          showRange(parseInt(match[1], 10), parseInt(match[2], 10));
          $overlay.hide();
        });

      $overlay
        .find(".msg-range-btn-reset")
        .off("click")
        .on("click", function () {
          resetToDefault();
          $overlay.hide();
        });

      $overlay
        .find(".msg-range-btn-hidden")
        .off("click")
        .on("click", async function () {
          await renderHiddenFloors($overlay);
        });

      $input.off("keydown").on("keydown", function (e) {
        if (e.key === "Enter") $overlay.find(".msg-range-btn-confirm").click();
        if (e.key === "Escape") $overlay.hide();
      });
    }

    return { openRangeDialog, resetToDefault };
  })();

  // =========================================================
  // Module 3: Radial Menu (long-press)
  // =========================================================
  const RadialMenu = (() => {
    const LONG_PRESS_DURATION = 400;
    const MOVE_THRESHOLD = 10;
    const SWIPE_THRESHOLD = 60;
    const MENU_CONTAINER_ID = "radial-menu-container";
    const BUTTON_CLASS = "radial-menu-button";
    const SELECTED_CLASS = "selected";
    const MENU_RADIUS = 90;

    const BUTTONS_CONFIG = [
      { id: "showMessageRange", angle: 0, icon: "fa-eye" },
      { id: "toggleFullscreen", angle: 45, icon: "fa-expand" },
      { id: "scrollToTop", angle: 90, icon: "fa-arrow-up" },
      { id: "deleteMessage", angle: 135, icon: "fa-trash-can" },
      { id: "editOrConfirm", angle: 180, icon: "fa-pencil" },
      { id: "openPresetQuickMenu", angle: 225, icon: "fa-list" },
      { id: "scrollToBottom", angle: 270, icon: "fa-arrow-down" },
      { id: "openPresetSettings", angle: 315, icon: "fa-tags" },
    ];

    let touchTimer = null;
    let menuVisible = false;
    let selectedButton = null;
    let longPressedCard = null;
    let isPossiblyLongPress = false;
    let pressCoords = { x: 0, y: 0 };
    let animationFrameId = null;
    let fingerCoords = { x: 0, y: 0 };
    let buttonDataCache = [];
    let isEditingMode = false;
    let editingMesElement = null;
    let isBound = false;

    const mapValue = (v, fl, fh, tl, th) => tl + ((th - tl) * (Math.max(fl, Math.min(v, fh)) - fl)) / (fh - fl);

    function injectMenuStyles() {
      const pDoc = parentWin().document;
      const p$ = parent$();
      const STYLE_ID = "radial-menu-styles";
      p$(`#${STYLE_ID}`, pDoc).remove();
      const styles = `<style id="${STYLE_ID}">
@keyframes glowing{0%{background-position:0 50%}50%{background-position:100% 50%}100%{background-position:0 50%}}
#${MENU_CONTAINER_ID}{position:fixed;top:0;left:0;width:100%;height:100%;z-index:9999;pointer-events:none;display:none}
.${BUTTON_CLASS}{position:absolute;width:44px;height:44px;background:rgba(40,40,40,0.9);color:#fff;border:2px solid transparent;border-radius:50%;display:flex;align-items:center;justify-content:center;font-size:20px;pointer-events:auto;transition:transform .15s cubic-bezier(.25,.1,.25,1);transform:translate(-50%,-50%);box-shadow:0 4px 15px rgba(0,0,0,0.4)}
.${BUTTON_CLASS}::before{content:'';position:absolute;top:-4px;left:-4px;width:calc(100% + 8px);height:calc(100% + 8px);background:linear-gradient(45deg,#ffafcc,#bde0fe,#ffc8dd,#fcf6bd,#ffafcc);background-size:400% 400%;border-radius:50%;z-index:-1;animation:glowing 10s ease infinite;filter:blur(5px);opacity:0.8;transition:opacity .15s,filter .15s}
.${BUTTON_CLASS}.${SELECTED_CLASS}::before{opacity:1;filter:blur(8px)}
.${BUTTON_CLASS}[data-id='scrollToTop'].${SELECTED_CLASS},.${BUTTON_CLASS}[data-id='scrollToBottom'].${SELECTED_CLASS}{background:#328242}
.${BUTTON_CLASS}[data-id='deleteMessage'].${SELECTED_CLASS}{background:#d9534f}
.${BUTTON_CLASS}[data-id='editOrConfirm'].${SELECTED_CLASS}{background:#f0ad4e}
.${BUTTON_CLASS}[data-id='showMessageRange'].${SELECTED_CLASS},.${BUTTON_CLASS}[data-id='openPresetQuickMenu'].${SELECTED_CLASS}{background:#5bc0de}
.${BUTTON_CLASS}[data-id='toggleFullscreen'].${SELECTED_CLASS}{background:#6a5acd}
.${BUTTON_CLASS}[data-id='openPresetSettings'].${SELECTED_CLASS}{background:#e67e22}
</style>`;
      p$(pDoc.head).append(styles);
    }

    function createMenuUI() {
      const pDoc = parentWin().document;
      const p$ = parent$();
      p$(`#${MENU_CONTAINER_ID}`, pDoc).remove();
      const $container = p$("<div/>", { id: MENU_CONTAINER_ID });
      BUTTONS_CONFIG.forEach((cfg) => {
        $container.append(p$("<div/>", { class: BUTTON_CLASS, "data-id": cfg.id }).html(`<i class="fa-solid ${cfg.icon}"></i>`));
      });
      $container.appendTo(p$("body", pDoc));
    }

    function toggleFullscreen() {
      const doc = parentWin().document;
      const el = doc.documentElement;
      const isFs = doc.fullscreenElement || doc.webkitFullscreenElement;
      if (isFs) (doc.exitFullscreen || doc.webkitExitFullscreen).call(doc);
      else (el.requestFullscreen || el.webkitRequestFullscreen).call(el, { navigationUI: "hide" });
    }

    function findTopMessage($s) {
      let t = null;
      let min = Infinity;
      $s.find(".mes:visible").each(function () {
        const r = this.getBoundingClientRect();
        const cr = $s[0].getBoundingClientRect();
        if (r.bottom > cr.top && r.top < cr.bottom && r.top < min) {
          min = r.top;
          t = this;
        }
      });
      return t;
    }

    function findBottomMessage($s) {
      let b = null;
      let max = -Infinity;
      $s.find(".mes:visible").each(function () {
        const r = this.getBoundingClientRect();
        const cr = $s[0].getBoundingClientRect();
        if (r.bottom > cr.top && r.top < cr.bottom && r.bottom > max) {
          max = r.bottom;
          b = this;
        }
      });
      return b;
    }

    function scrollToTop() {
      const $s = parent$()(EXT.selectors.chat);
      if (!$s.length) return;
      const t = findTopMessage($s);
      if (!t) return;
      if (Math.abs(t.getBoundingClientRect().top - $s[0].getBoundingClientRect().top) < 5) {
        const $p = parent$()(t).prev(".mes");
        if ($p.length) $p[0].scrollIntoView({ behavior: "smooth", block: "start" });
        else toastr.info("已是首条");
      } else t.scrollIntoView({ behavior: "smooth", block: "start" });
    }

    function scrollToBottom() {
      const $s = parent$()(EXT.selectors.chat);
      if (!$s.length) return;
      const b = findBottomMessage($s);
      if (!b) return;
      if (Math.abs(b.getBoundingClientRect().bottom - $s[0].getBoundingClientRect().bottom) < 5) {
        const $n = parent$()(b).next(".mes");
        if ($n.length) $n[0].scrollIntoView({ behavior: "smooth", block: "end" });
        else toastr.info("已是末条");
      } else b.scrollIntoView({ behavior: "smooth", block: "end" });
    }

    function deleteMessage() {
      if (!longPressedCard) return;
      const $m = parent$()(longPressedCard);
      const $e = $m.find(EXT.selectors.messageEditBtn);
      const $d = $m.find(EXT.selectors.messageDeleteBtn);
      if ($e.length && $d.length) {
        $e.trigger("click");
        $d.trigger("click");
      } else toastr.error("删除失败");
    }

    function editOrConfirm() {
      if (!longPressedCard) return;
      const $m = parent$()(longPressedCard);
      const $e = $m.find(EXT.selectors.messageEditBtn);
      if ($e.length && $e.is(":visible")) $e.trigger("click");
      else {
        const $d = $m.find(EXT.selectors.messageDoneBtn);
        if ($d.length) $d.trigger("click");
        else toastr.error("操作失败");
      }
    }

    function isMessageEditing($mes) {
      return $mes.find(EXT.selectors.messageDoneBtn).length > 0 && $mes.find(EXT.selectors.messageDoneBtn).is(":visible");
    }

    function saveMessageEdit($mes) {
      const $doneBtn = $mes.find(EXT.selectors.messageDoneBtn);
      if ($doneBtn.length && $doneBtn.is(":visible")) {
        $doneBtn.trigger("click");
        toastr.success("已保存编辑");
        return true;
      }
      return false;
    }

    function updateScales() {
      let sel = null;
      for (const b of buttonDataCache) {
        const dx = b.center.x - fingerCoords.x;
        const dy = b.center.y - fingerCoords.y;
        const dist = Math.sqrt(dx * dx + dy * dy);
        const scale = mapValue(dist, 22, 180, 1.2, 0.55);
        b.element.style.transform = `translate(-50%, -50%) scale(${scale})`;
        if (dist < b.radius + 5) {
          b.element.classList.add(SELECTED_CLASS);
          sel = b.element;
        } else b.element.classList.remove(SELECTED_CLASS);
      }
      selectedButton = sel;
      animationFrameId = null;
    }

    function onTouchMove(e) {
      const t = e.originalEvent.touches[0];

      if (isEditingMode && editingMesElement) {
        const deltaX = t.clientX - pressCoords.x;
        const deltaY = Math.abs(t.clientY - pressCoords.y);
        if (deltaX > SWIPE_THRESHOLD && deltaY < 50) {
          saveMessageEdit(parent$()(editingMesElement));
          isEditingMode = false;
          editingMesElement = null;
          isPossiblyLongPress = false;
          if (touchTimer) clearTimeout(touchTimer);
          return;
        }
      }

      if (!menuVisible) {
        if (isPossiblyLongPress) {
          const d = Math.sqrt((t.clientX - pressCoords.x) ** 2 + (t.clientY - pressCoords.y) ** 2);
          if (d > MOVE_THRESHOLD) {
            isPossiblyLongPress = false;
            if (touchTimer) clearTimeout(touchTimer);
          }
        }
        return;
      }

      e.preventDefault();
      fingerCoords = { x: t.clientX, y: t.clientY };
      if (!animationFrameId) animationFrameId = parentWin().requestAnimationFrame(updateScales);
    }

    function onTouchStart(e) {
      if (touchTimer) clearTimeout(touchTimer);
      const t = e.originalEvent.touches[0];
      pressCoords = { x: t.clientX, y: t.clientY };
      longPressedCard = e.currentTarget;
      isPossiblyLongPress = true;

      const $mes = parent$()(e.currentTarget);
      if (isMessageEditing($mes)) {
        isEditingMode = true;
        editingMesElement = e.currentTarget;
        return;
      }
      isEditingMode = false;
      editingMesElement = null;

      touchTimer = setTimeout(() => {
        if (!isPossiblyLongPress) return;

        menuVisible = true;
        const $c = parent$()(`#${MENU_CONTAINER_ID}`);
        buttonDataCache = [];

        $c.find(`.${BUTTON_CLASS}`).each(function () {
          const id = parent$()(this).data("id");
          const cfg = BUTTONS_CONFIG.find((c) => c.id === id);
          if (!cfg) return;

          const r = MENU_RADIUS;
          const a = (cfg.angle * Math.PI) / 180;
          const fL = pressCoords.x + r * Math.cos(a);
          const fT = pressCoords.y - r * Math.sin(a);

          parent$()(this).css({ left: `${fL}px`, top: `${fT}px` });
          buttonDataCache.push({ element: this, center: { x: fL, y: fT }, radius: 22 });
        });

        $c.show();
      }, LONG_PRESS_DURATION);
    }

    function onTouchEnd() {
      if (animationFrameId) {
        parentWin().cancelAnimationFrame(animationFrameId);
        animationFrameId = null;
      }
      if (touchTimer) clearTimeout(touchTimer);
      isPossiblyLongPress = false;

      if (isEditingMode) {
        isEditingMode = false;
        editingMesElement = null;
        return;
      }

      if (menuVisible) {
        if (selectedButton) {
          const id = parent$()(selectedButton).data("id");
          try {
            switch (id) {
              case "scrollToTop":
                scrollToTop();
                break;
              case "scrollToBottom":
                scrollToBottom();
                break;
              case "deleteMessage":
                deleteMessage();
                break;
              case "editOrConfirm":
                editOrConfirm();
                break;
              case "showMessageRange":
                MessageRange.openRangeDialog();
                break;
              case "toggleFullscreen":
                toggleFullscreen();
                break;
              case "openPresetQuickMenu":
                PresetTagger.openQuickMenu();
                break;
              case "openPresetSettings":
                // reserved
                break;
            }
          } catch (err) {
            console.error(`${EXT.logPrefix} RadialMenu error:`, err);
            toastr.error("操作出错");
          }
        }

        parent$()(`#${MENU_CONTAINER_ID}`).hide();
        parent$()(`.${BUTTON_CLASS}`).removeClass(SELECTED_CLASS).css("transform", "translate(-50%, -50%) scale(1)");
        menuVisible = false;
        selectedButton = null;
        longPressedCard = null;
      }
    }

    function bindChatEventsWithRetry(retryLeft = 25) {
      const p$ = parent$();
      const $chat = p$(EXT.selectors.chat, parentWin().document);
      if (!$chat.length) {
        if (retryLeft > 0) return setTimeout(() => bindChatEventsWithRetry(retryLeft - 1), 300);
        console.warn(`${EXT.logPrefix} #chat not found, bind failed`);
        return;
      }

      $chat.off(".radialMenu");
      $chat.on("touchstart.radialMenu", EXT.selectors.message, onTouchStart);
      $chat.on("touchmove.radialMenu", EXT.selectors.message, onTouchMove);
      $chat.on("touchend.radialMenu touchcancel.radialMenu", EXT.selectors.message, onTouchEnd);

      isBound = true;
      log("径向菜单事件绑定完成");
    }

    async function init() {
      injectMenuStyles();
      createMenuUI();
      setTimeout(() => PresetTagger.init(), 800);
      bindChatEventsWithRetry();
    }

    return { init, bindChatEventsWithRetry };
  })();

  // =========================================================
  // Extension entry
  // =========================================================
  async function initExtension() {
    log("初始化扩展 (SillyTavern 1.15)");
    try {
      await RadialMenu.init();
    } catch (e) {
      console.error(`${EXT.logPrefix} init failed:`, e);
    }
  }

  // Delay slightly to let ST UI boot.
  setTimeout(initExtension, 500);
})();
