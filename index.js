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

    // 存储方案 v1.1.1：
    // - 分组：存预设自身 extensions.quickPlatterGroups
    //   （同时写 entryGrouping 兼容其他工具），跟随预设文件跨 ST/TT，不进 settings.json
    // - UI 状态（字号/折叠/滚动位置）：localStorage，丢了也无所谓
    // - extensionSettings.presetTagger 仅作旧数据迁移来源，迁完清理
    const UI_STORAGE_KEY = "quickPlatter_ui_v1";
    const BEAUTIFY_OVERLAY_ID = "qp-beautify-overlay";
    const NIGHT_DIM_ID = "qp-night-dim";
    const READING_FONT_STYLE_ID = "qp-reading-font-style";
    const LEGACY_LS_KEY = "presetTagger_settings";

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
    let uiState = { fontSizeLevel: 0, quickMenuState: {}, groupCollapseState: {}, beautify: { mode: "bg", preset: "night", bgOn: false, brightness: 45, blur: 0, bubble: 55, night: false, dim: 35, fontScale: 100 } };
    let legacySettings = null; // 旧 extensionSettings.presetTagger，迁移后置 null
    const groupsCache = new Map(); // presetName -> groups[]
    const persistTimers = new Map();

    // 管理态
    let manageMode = false;
    let manageSelected = new Set();
    let rangeSelectMode = false;   // 区间选择：点起点再点终点
    let rangeAnchorKey = null;
    let lastRenderKeys = [];       // 面板当前条目顺序（批量选择用）
    let lastUngroupedKeys = [];
    let lastVisibleKeys = [];     // 当前可见条目（展开组+未分组），批量选择只作用于可见条目
    const groupsFingerprint = new Map(); // presetName -> 上次解析的 extensions 指纹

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
        if (p) return getPromptKey(p);
        // 旧数据可能把 identifier 存成了 id:xxx，剥前缀再按 identifier/id/name 找
        const raw = s.substring(s.indexOf(":") + 1);
        const q = (preset?.prompts || []).find(x =>
          String(x?.identifier ?? "").trim() === raw ||
          String(x?.id ?? "").trim() === raw ||
          String(x?.name ?? "").trim() === raw);
        return q ? getPromptKey(q) : null;
      }
      let p = (preset?.prompts || []).find(x => String(x?.identifier ?? "").trim() === s);
      if (p) return getPromptKey(p);
      p = (preset?.prompts || []).find(x => String(x?.id ?? "").trim() === s);
      if (p) return getPromptKey(p);
      p = (preset?.prompts || []).find(x => String(x?.name ?? "").trim() === s);
      if (p) return getPromptKey(p);
      return null;
    }

    // 稳定分组 id：已有 id 沿用；没有的按 名称+成员 确定性生成，落盘后不再变
    function stableGroupId(g, idx) {
      const existing = String(g?.id ?? "").trim();
      if (existing) return existing;
      const seed = `${String(g?.name ?? "分组")}|${(Array.isArray(g?.items) ? g.items : []).join(",")}|${idx}`;
      let h = 5381;
      for (let i = 0; i < seed.length; i++) h = ((h << 5) + h + seed.charCodeAt(i)) >>> 0;
      return `qp-${h.toString(36)}`;
    }

    function normalizeGroups(groups) {
      if (!Array.isArray(groups)) return [];
      const seenIds = new Set();
      return groups
        .filter((g) => g && typeof g === "object")
        .map((g, idx) => {
          let id = stableGroupId(g, idx);
          while (seenIds.has(id)) id = `${id}-${idx}`;
          seenIds.add(id);
          return {
            id,
            name: String(g.name ?? "分组").trim() || "分组",
            items: dedupePreserveOrder(
              (Array.isArray(g.items) ? g.items : []).map((item) => String(item))
            ),
            collapsed: !!g.collapsed,
            enabled: g.enabled !== false,
            order: Number.isFinite(Number(g.order)) ? Number(g.order) : idx,
          };
        });
    }

    function groupsSourceFingerprint(preset) {
      const ext = preset?.extensions || {};
      try {
        return JSON.stringify([ext.baibaiToolkit?.presetPromptGroups ?? null,
          ext.entryGrouping ?? null, ext.quickPlatterGroups ?? null]);
      } catch (e) { return ""; }
    }

    // 读取优先级：柏宝箱 baibaiToolkit > entryGrouping 成员列表 > entryGrouping 范围
    //              > quickPlatterGroups（旧版）> 旧 settings
    function getGroups(presetName, preset, allKeys) {
      const fp = groupsSourceFingerprint(preset);
      if (groupsCache.has(presetName)) {
        // 外部扩展改了分组且本地没有待落盘修改时，重新解析实现联动
        if (groupsFingerprint.get(presetName) === fp || persistTimers.has(presetName)) {
          return groupsCache.get(presetName);
        }
      }
      let groups = parseBaibaiGroups(preset)
        || parseEntryGroupingMembers(preset, allKeys)
        || parseEntryGrouping(presetName, preset, allKeys);
      if (!groups) {
        const ext = preset?.extensions || {};
        if (Array.isArray(ext.quickPlatterGroups)) groups = normalizeGroups(ext.quickPlatterGroups);
        else if (legacySettings?.presetGroups?.[presetName]) {
          groups = normalizeGroups(legacySettings.presetGroups[presetName]);
        }
      }
      groups = groups || [];
      // items 统一解析为当前 promptKey 格式（兼容旧的无前缀/id: 前缀写法）
      groups.forEach((g) => {
        g.items = dedupePreserveOrder((g.items || [])
          .map((k) => resolveEntryGroupingIdentifierToPromptKey(preset, k) || k));
      });
      // 折叠状态以 localStorage 为准
      groups.forEach((g) => {
        const c = uiState.groupCollapseState?.[presetName]?.[g.name];
        if (c !== undefined) g.collapsed = !!c;
      });
      groupsCache.set(presetName, groups);
      groupsFingerprint.set(presetName, fp);
      return groups;
    }


    // 柏宝箱在原生界面改分组时，先改运行时 oai_settings.extensions，
    // 落盘到预设文件可能延迟；只读预设文件会看不到新增分组。
    // 打开面板/每次渲染前读运行时：运行时 baibai 与缓存/文件都不同且非空时，
    // 以运行时为准采用，并同步回三格式落盘。运行时为空不覆盖文件数据
    // （防 ST 未把 extensions 装进运行时就把分组清掉）。
    async function refreshRuntimeGroups(presetName, preset, allKeys) {
      try {
        if (!presetName || presetName === "in_use") return;
        if (persistTimers.has(presetName)) return; // 本地有待落盘修改，不被运行时旧数据覆盖
        const loadedName = parentWin().TavernHelper?.getLoadedPresetName?.();
        if (!loadedName || loadedName !== presetName) return;
        const mods = await loadStModules();
        if (!mods) return;
        const runtimeExt = mods.openai?.oai_settings?.extensions
          || mods.openai?.promptManager?.serviceSettings?.extensions;
        if (!runtimeExt || typeof runtimeExt !== "object") return;
        const runtimeBaibai = runtimeExt.baibaiToolkit?.presetPromptGroups;
        const hasRuntimeGroups = runtimeBaibai && Array.isArray(runtimeBaibai.groups) && runtimeBaibai.groups.length > 0;
        if (!hasRuntimeGroups) return;
        const runtimeFp = groupsSourceFingerprint({ extensions: runtimeExt });
        const fileFp = groupsSourceFingerprint(preset);
        if (runtimeFp === fileFp) return;               // 与文件一致，无新数据
        if (groupsCache.has(presetName) && groupsFingerprint.get(presetName) === runtimeFp) return; // 已采用过
        const fakePreset = { prompts: preset?.prompts || [], extensions: runtimeExt };
        const groups = parseBaibaiGroups(fakePreset)
          || parseEntryGroupingMembers(fakePreset, allKeys);
        if (!groups || !groups.length) return;
        groups.forEach((g) => {
          g.items = dedupePreserveOrder((g.items || [])
            .map((k) => resolveEntryGroupingIdentifierToPromptKey(preset, k) || k));
          const c = uiState.groupCollapseState?.[presetName]?.[g.name];
          if (c !== undefined) g.collapsed = !!c;
        });
        groupsCache.set(presetName, groups);
        // 指纹记为文件指纹：紧接着的 getGroups 直接返回缓存，不回读旧文件覆盖；
        // persist 落盘后指纹更新为新文件指纹，运行时与文件一致不再重复采用。
        groupsFingerprint.set(presetName, fileFp);
        persistPresetData(presetName, true);
        log("已同步柏宝箱运行时分组:", groups.map((g) => g.name).join(","));
      } catch (e) {
        log("读取运行时分组失败（回退预设文件）:", e);
      }
    }

    // 柏宝箱格式：extensions.baibaiToolkit.presetPromptGroups
    //   { groups:[{id,name,order,collapsed,enabled}], prompts:{<identifier>:{groupId}} }
    function parseBaibaiGroups(preset) {
      const data = preset?.extensions?.baibaiToolkit?.presetPromptGroups;
      if (!data || !Array.isArray(data.groups) || !data.groups.length) return null;
      const promptsMap = (data.prompts && typeof data.prompts === "object") ? data.prompts : {};
      const byId = new Map();
      const groups = data.groups
        .filter((g) => g && typeof g === "object")
        .slice()
        .sort((a, b) => (Number(a.order) || 0) - (Number(b.order) || 0))
        .map((g, idx) => {
          const group = {
            id: String(g.id ?? "").trim() || stableGroupId(g, idx),
            name: String(g.name ?? "分组").trim() || "分组",
            items: [],
            collapsed: !!g.collapsed,
            enabled: g.enabled !== false,
            order: Number.isFinite(Number(g.order)) ? Number(g.order) : idx,
          };
          byId.set(group.id, group);
          return group;
        });
      Object.entries(promptsMap).forEach(([identifier, info]) => {
        const group = byId.get(String(info?.groupId ?? ""));
        if (!group) return;
        const key = resolveEntryGroupingIdentifierToPromptKey(preset, identifier);
        if (key) group.items.push(key);
      });
      return groups.length ? groups : null;
    }

    // entryGrouping 成员列表格式：[{id,name,memberIdentifiers:[...]}]
    function parseEntryGroupingMembers(preset, allKeys) {
      const ext = preset?.extensions || {};
      const entryGrouping = Array.isArray(ext.entryGrouping)
        ? ext.entryGrouping
        : Array.isArray(preset?.entryGrouping) ? preset.entryGrouping : null;
      if (!entryGrouping || !entryGrouping.some((g) => Array.isArray(g?.memberIdentifiers))) return null;
      const allKeySet = new Set(Array.isArray(allKeys) ? allKeys : getSelectableKeys(preset));
      const used = new Set();
      const out = entryGrouping
        .filter((g) => g && typeof g === "object")
        .map((g, idx) => {
          const items = dedupePreserveOrder((Array.isArray(g.memberIdentifiers) ? g.memberIdentifiers : [])
            .map((raw) => resolveEntryGroupingIdentifierToPromptKey(preset, raw))
            .filter((k) => k && allKeySet.has(k) && !used.has(k)));
          items.forEach((k) => used.add(k));
          return {
            id: String(g.id ?? "").trim() || stableGroupId({ name: g.name, items }, idx),
            name: String(g.name ?? "分组").trim() || "分组",
            items,
            collapsed: !!g.collapsed,
            enabled: g.enabled !== false,
            order: idx,
          };
        });
      return out.length ? out : null;
    }

    // entryGrouping 区间格式兜底：[{id,name,startIdentifier,endIdentifier,mode}]
    function parseEntryGrouping(presetName, preset, allKeys) {
      const ext = preset?.extensions || {};
      const entryGrouping = Array.isArray(ext.entryGrouping)
        ? ext.entryGrouping
        : Array.isArray(preset?.entryGrouping)
          ? preset.entryGrouping
          : null;
      if (!entryGrouping || !entryGrouping.length) return null;

      const orderedKeys = getSelectablePrompts(preset, true).map(getPromptKey).filter(Boolean);
      const allKeySet = new Set(Array.isArray(allKeys) ? allKeys : orderedKeys);
      const used = new Set();
      const out = [];
      entryGrouping.forEach((g, idx) => {
        const name = String(g?.name ?? "分组").trim() || "分组";
        const startKey = resolveEntryGroupingIdentifierToPromptKey(preset, g?.startIdentifier ?? g?.start_identifier);
        const endKey = resolveEntryGroupingIdentifierToPromptKey(preset, g?.endIdentifier ?? g?.end_identifier);
        if (!startKey || !endKey) return;
        const i0 = orderedKeys.indexOf(startKey);
        const i1 = orderedKeys.indexOf(endKey);
        if (i0 === -1 || i1 === -1) return;
        const items = orderedKeys
          .slice(Math.min(i0, i1), Math.max(i0, i1) + 1)
          .filter((k) => allKeySet.has(k) && !used.has(k));
        if (!items.length) return;
        items.forEach((k) => used.add(k));
        out.push({
          id: String(g?.id ?? "").trim() || stableGroupId({ name, items }, idx),
          name, items, collapsed: !!g?.collapsed, enabled: g?.enabled !== false, order: idx,
        });
      });
      return out.length ? out : null;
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

    // entryGrouping 双写：memberIdentifiers（成员列表）+ 起止范围，兼容两类读取方
    function groupsToEntryGrouping(preset, groups) {
      return normalizeGroups(groups).map((g) => {
        const orderedKeys = sortKeysByPresetOrder(preset, g.items || []);
        const memberIdentifiers = orderedKeys.map((k) => promptKeyToEntryIdentifier(preset, k));
        return {
          id: g.id,
          name: g.name,
          memberIdentifiers,
          startIdentifier: memberIdentifiers[0] ?? "",
          endIdentifier: memberIdentifiers[memberIdentifiers.length - 1] ?? "",
          mode: "inclusive",
        };
      });
    }

    // 柏宝箱格式：extensions.baibaiToolkit.presetPromptGroups
    function groupsToBaibai(preset, groups) {
      const normalized = normalizeGroups(groups);
      const prompts = {};
      normalized.forEach((g) => {
        (g.items || []).forEach((k) => {
          prompts[promptKeyToEntryIdentifier(preset, k)] = { groupId: g.id };
        });
      });
      return {
        version: 1,
        groups: normalized.map((g, idx) => ({
          id: g.id,
          name: g.name,
          order: idx,
          collapsed: !!g.collapsed,
          enabled: g.enabled !== false,
        })),
        prompts,
      };
    }

    // 运行时同步：柏宝箱等扩展读的是运行时 oai_settings.extensions 且有自己的
    // 分组缓存（只在预设切换/导入/改名/删除事件时重读），只写预设文件它看不到，
    // 甚至会用旧缓存把我们的修改覆盖回去。所以落盘后还要：
    // 1) 把三格式写进 oai_settings / promptManager.serviceSettings 的 extensions；
    // 2) 发 OAI_PRESET_IMPORT_READY 让柏宝箱清掉分组缓存重读；
    // 3) 发 OAI_PRESET_CHANGED_AFTER 让它刷新预设列表 UI。
    // 全部 try/catch，拿不到 ST 模块时静默跳过（预设文件已落盘，切换预设后仍生效）。
    let stModulesPromise = null;
    function loadStModules() {
      if (!stModulesPromise) {
        stModulesPromise = (async () => {
          const w = parentWin();
          const bases = ["/", ""];
          try {
            const dir = w.location.pathname.replace(/[^/]*$/, "");
            if (dir && dir !== "/") bases.unshift(dir);
          } catch (e) {}
          let openai = null, script = null;
          for (const base of bases) {
            if (!openai) { try { openai = await import(base + "scripts/openai.js"); } catch (e) {} }
            if (!script) { try { script = await import(base + "script.js"); } catch (e) {} }
            if (openai && script) break;
          }
          return (openai || script) ? { openai, script } : null;
        })().catch(() => null);
      }
      return stModulesPromise;
    }

    async function syncRuntimePresetExtensions(presetName, normalized) {
      try {
        const loadedName = parentWin().TavernHelper?.getLoadedPresetName?.();
        if (!loadedName || loadedName !== presetName) return;
        const preset = getPresetSafe("in_use") || getPresetSafe(presetName);
        if (!preset) return;
        const baibai = groupsToBaibai(preset, normalized);
        const entryGrouping = groupsToEntryGrouping(preset, normalized);
        const qpGroups = normalized.map(({ id, name, items, collapsed }) => ({ id, name, items, collapsed }));
        const mods = await loadStModules();
        if (!mods) return;
        const targets = [mods.openai?.oai_settings, mods.openai?.promptManager?.serviceSettings];
        for (const target of targets) {
          if (!target || typeof target !== "object") continue;
          if (!target.extensions || typeof target.extensions !== "object") target.extensions = {};
          target.extensions.baibaiToolkit = {
            ...(target.extensions.baibaiToolkit || {}),
            presetPromptGroups: JSON.parse(JSON.stringify(baibai)),
          };
          target.extensions.entryGrouping = JSON.parse(JSON.stringify(entryGrouping));
          target.extensions.quickPlatterGroups = JSON.parse(JSON.stringify(qpGroups));
          delete target.extensions.entry_grouping;
        }
        const eventSource = mods.script?.eventSource;
        const event_types = mods.script?.event_types;
        if (eventSource?.emit && event_types) {
          if (event_types.OAI_PRESET_IMPORT_READY) {
            await eventSource.emit(event_types.OAI_PRESET_IMPORT_READY, {
              presetName,
              data: { extensions: { baibaiToolkit: { presetPromptGroups: JSON.parse(JSON.stringify(baibai)) }, entryGrouping: JSON.parse(JSON.stringify(entryGrouping)) } },
            });
          }
          if (event_types.OAI_PRESET_CHANGED_AFTER) {
            await eventSource.emit(event_types.OAI_PRESET_CHANGED_AFTER);
          }
        }
      } catch (e) {
        log("运行时同步分组失败（预设文件已落盘）:", e);
      }
    }

    // 把分组写回预设文件（节流合并，同一预设 800ms 内多次修改只写一次）
    function persistPresetData(presetName, immediate = false) {
      if (!presetName || presetName === "in_use") return;
      if (persistTimers.has(presetName)) clearTimeout(persistTimers.get(presetName));
      persistTimers.set(presetName, setTimeout(async () => {
        persistTimers.delete(presetName);
        if (!parentWin().TavernHelper?.updatePresetWith) return;
        const groups = groupsCache.get(presetName);
        let lastNormalized = null;
        const writeFn = (preset) => {
          if (!preset.extensions) preset.extensions = {};
          if (groups) {
            const normalized = normalizeGroups(groups);
            lastNormalized = normalized;
            // 三格式同步：柏宝箱 / entryGrouping / 旧版 quickPlatterGroups
            preset.extensions.baibaiToolkit = {
              ...(preset.extensions.baibaiToolkit || {}),
              presetPromptGroups: groupsToBaibai(preset, normalized),
            };
            preset.extensions.entryGrouping = groupsToEntryGrouping(preset, normalized);
            preset.extensions.quickPlatterGroups = normalized.map(
              ({ id, name, items, collapsed }) => ({ id, name, items, collapsed })
            );
            groupsFingerprint.set(presetName, groupsSourceFingerprint(preset));
          }
          delete preset.extensions.entry_grouping;
          return preset;
        };
        try {
          await parentWin().TavernHelper.updatePresetWith(presetName, writeFn);
          const loadedName = parentWin().TavernHelper.getLoadedPresetName?.();
          if (loadedName === presetName) {
            await parentWin().TavernHelper.updatePresetWith("in_use", writeFn);
          }
          if (lastNormalized) await syncRuntimePresetExtensions(presetName, lastNormalized);
        } catch (e) {
          log("保存分组到预设失败:", e);
        }
      }, immediate ? 0 : 800));
    }

    // ========== 设置持久化（UI 状态 localStorage + 旧数据迁移） ==========

    let uiSaveTimer = null;
    function saveUiState() {
      if (uiSaveTimer) clearTimeout(uiSaveTimer);
      uiSaveTimer = setTimeout(() => {
        try { localStorage.setItem(UI_STORAGE_KEY, JSON.stringify(uiState)); } catch (e) {}
      }, 600);
    }
    // 旧代码里 saveSettings() 的调用点大多是 UI 状态变更，统一走 localStorage 节流保存
    function saveSettings() { saveUiState(); }

    // 美化设置校验：非法值回默认，范围钳制。
    // v1.6.0 双模式：mode "bg"=背景调节（借鉴角色映幕思路：背景亮度/模糊+气泡浓度+昼夜字色），
    // mode "dim"=强力调暗（v1.5.2 整屏黑罩原样保留，兜底自带背景的主题）。
    // 旧存档 {night,dim,fontScale} 无 mode：迁移为强力模式，night/dim 原值保留，现有体验不变；
    // 全新用户无 beautify 存档：默认背景调节且未开启，不擅自改变主题外观。
    function normalizeBeautify(raw) {
      const b = (raw && typeof raw === "object") ? raw : {};
      const dim = Number(b.dim);
      const fontScale = Number(b.fontScale);
      const brightness = Number(b.brightness);
      const blur = Number(b.blur);
      const bubble = Number(b.bubble);
      const hasMode = b.mode === "bg" || b.mode === "dim";
      const isLegacy = !hasMode && ("night" in b || "dim" in b);
      return {
        mode: hasMode ? b.mode : (isLegacy ? "dim" : "bg"),
        preset: b.preset === "day" ? "day" : "night",
        bgOn: b.bgOn === true,
        brightness: Number.isFinite(brightness) ? clamp(Math.round(brightness), 30, 130) : 45,
        blur: Number.isFinite(blur) ? clamp(Math.round(blur), 0, 12) : 0,
        bubble: Number.isFinite(bubble) ? clamp(Math.round(bubble), 0, 90) : 55,
        night: b.night === true,
        dim: Number.isFinite(dim) ? clamp(Math.round(dim), 10, 85) : 35,
        fontScale: Number.isFinite(fontScale) ? clamp(Math.round(fontScale / 10) * 10, 90, 160) : 100,
      };
    }

    let uiStateLoaded = false;
    function loadUiState() {
      uiStateLoaded = true;
      try {
        const raw = localStorage.getItem(UI_STORAGE_KEY);
        if (raw) {
          const parsed = JSON.parse(raw);
          uiState = {
            fontSizeLevel: Number(parsed.fontSizeLevel) || 0,
            quickMenuState: parsed.quickMenuState || {},
            groupCollapseState: parsed.groupCollapseState || {},
            beautify: normalizeBeautify(parsed.beautify),
          };
          return;
        }
      } catch (e) {}
      // 首次：从旧数据里捞 UI 状态
      if (legacySettings) {
        uiState.fontSizeLevel = Number(legacySettings.fontSizeLevel) || 0;
        uiState.quickMenuState = legacySettings.quickMenuState || {};
        uiState.groupCollapseState = legacySettings.groupCollapseState || {};
        saveUiState();
      }
    }

    function loadLegacySettings() {
      try {
        const ctx = getContext();
        if (ctx?.extensionSettings?.presetTagger) {
          legacySettings = ctx.extensionSettings.presetTagger;
          return;
        }
      } catch (e) {}
      try {
        const raw = localStorage.getItem(LEGACY_LS_KEY);
        if (raw) legacySettings = JSON.parse(raw);
      } catch (e) {}
    }

    // 把旧分组逐预设迁入预设 extensions；全部成功才清理旧键
    async function migrateLegacySettings() {
      if (!legacySettings) return;
      const names = Object.keys(legacySettings.presetGroups || {});
      if (!names.length) { await cleanupLegacySettings(); return; }
      if (!parentWin().TavernHelper?.updatePresetWith) return;
      let allOk = true;
      for (const name of names) {
        try {
          const preset = parentWin().TavernHelper.getPreset(name);
          if (!preset) { allOk = false; continue; }
          const ext = preset.extensions || {};
          const hasNew = Array.isArray(ext.quickPlatterGroups) || Array.isArray(ext.entryGrouping) || !!ext.baibaiToolkit?.presetPromptGroups;
          if (hasNew) continue; // 已有新数据，不覆盖
          if (legacySettings.presetGroups?.[name]) {
            groupsCache.set(name, normalizeGroups(legacySettings.presetGroups[name]));
          }
          persistPresetData(name);
        } catch (e) { allOk = false; log("迁移预设失败:", name, e); }
      }
      if (allOk) {
        // 等节流写入落盘后再清理旧键
        setTimeout(() => cleanupLegacySettings(), 1500);
      } else {
        log("部分预设未迁移，保留旧数据下次重试");
      }
    }

    async function cleanupLegacySettings() {
      try {
        const ctx = getContext();
        if (ctx?.extensionSettings?.presetTagger) {
          delete ctx.extensionSettings.presetTagger;
          if (ctx.saveExtensionSettings) await ctx.saveExtensionSettings();
        }
      } catch (e) { log("清理旧设置失败:", e); return; }
      try { localStorage.removeItem(LEGACY_LS_KEY); } catch (e) {}
      legacySettings = null;
      log("旧 presetTagger 设置已迁移并清理");
    }

    // 性能：不再全量 getPreset 所有预设。下拉只取名字，面板只读当前预设。
    function getPresetNamesSafe() {
      try { return parentWin().TavernHelper.getPresetNames() || []; } catch (e) { return []; }
    }
    function getPresetSafe(name) {
      try { return parentWin().TavernHelper.getPreset(name); } catch (e) { return null; }
    }
    function invalidateCache() {
      groupsCache.clear();
      groupsFingerprint.clear();
    }

    function applyFontSize() {
      const p$ = parent$();
      const $targets = p$(`#${QUICK_MENU_ID}, #${EDITOR_ID}`);
      if ($targets.length) $targets.css("font-size", `${14 + uiState.fontSizeLevel}px`);
    }

    function changeFontSize(delta) {
      uiState.fontSizeLevel = clamp(uiState.fontSizeLevel + delta, -3, 5);
      applyFontSize();
      saveSettings();
    }

    // ========== 美化：双模式（背景调节 / 强力调暗）+ 阅读字号 ==========
    // 背景调节借鉴「角色映幕」主题思路：只调背景层亮度/模糊 + 气泡底色浓度，
    // 正文颜色随昼夜预设，保证任何浓度下字可见；不用 backdrop-filter
    // （滚动时实时计算太贵），filter 只作用于静态背景 #bg1。
    // 强力调暗为 v1.5.2 原行为：整屏静态黑罩 + 消息层抬升深底浅字，
    // 兜底自带背景、背景滑杆无反应的主题。两模式都无定时器/轮询/观察器。
    function applyBeautify() {
      uiState.beautify = normalizeBeautify(uiState.beautify);
      const { mode, preset, bgOn, brightness, blur, bubble, night, dim, fontScale } = uiState.beautify;
      const doc = parentWin().document;
      const dimActive = mode === "dim" && night;
      const bgActive = mode === "bg" && bgOn;

      let dimEl = doc.getElementById(NIGHT_DIM_ID);
      if (dimActive) {
        if (!dimEl) {
          dimEl = doc.createElement("div");
          dimEl.id = NIGHT_DIM_ID;
          doc.body.appendChild(dimEl);
        }
        // z-index 盖住聊天与酒馆界面（轮盘 9999），低于各面板 overlay（10001），
        // 美化面板在它之上，滑杆可拖、效果实时可见
        dimEl.style.cssText = `position:fixed;top:0;left:0;width:100%;height:100vh;background:#000;opacity:${dim / 100};pointer-events:none;z-index:10000;`;
      } else if (dimEl) {
        dimEl.remove();
      }

      // 全部规则合并在同一个 style 元素管理，不叠加多个 style：
      // 无任何生效项时移除 style，模式切换/关闭不残留。
      const rules = [];
      if (fontScale !== 100) {
        // 只作用于聊天正文，不影响菜单/按钮/输入框/预设面板字号
        rules.push(`#chat .mes_text{font-size:${fontScale}% !important;line-height:1.6 !important;}`);
      }
      if (dimActive) {
        // 强力调暗（v1.5.2 原样）：消息层整体抬到暗罩之上并自带深色底，再配浅字。
        // 用户主题是浅色背景+深色字，只提亮字色会让浅字压在被罩压灰的
        // 浅背景上看不见（v1.5.1 真机反馈）；气泡底可能在 .mes 或
        // .mes_block，两处都处理（.mes_block 透明让 .mes 深底透出）。
        // 酒馆其余界面（顶栏/输入框/QR/背景）仍在罩下被压暗。
        // 只改基色，内联彩色 span 不受影响；关闭随 style 一并移除、完全还原
        rules.push(`#chat .mes{position:relative;z-index:10001;background:rgba(16,16,19,0.94) !important;border-color:rgba(255,255,255,0.08) !important;}`);
        rules.push(`#chat .mes_block{background:transparent !important;}`);
        rules.push(`#chat .mes_text,#chat .name_text,#chat .mes_reasoning{color:#e9e4da !important;}`);
        rules.push(`#chat .mes_text q{color:#d8b4c8 !important;}`);
        rules.push(`#chat .mes .avatar img{filter:brightness(0.82);}`);
      }
      if (bgActive) {
        // 背景层：酒馆标准背景元素 #bg1。自带背景的主题或 TT 差异下
        // #bg1 可能不存在/不承载背景图，此时规则静默无命中，气泡与字色仍生效，
        // 面板里有小字提示切强力调暗。亮度 30-130：夜间压暗、日间提亮；
        // 模糊 0-12px 只糊背景图，不糊文字。
        if (blur > 0 || brightness !== 100) {
          rules.push(`#bg1{filter:blur(${blur}px) brightness(${brightness}%) !important;}`);
        }
        // 气泡层：底色浓度 0-90%，昼夜预设决定气泡色与字色配对，
        // 浓度低时靠背景亮度配合（预览行实时可见）。不抬层级、不盖罩，
        // 顶栏/输入框/QR 保持主题原样。
        const day = preset === "day";
        const bubbleBg = day ? `rgba(255,255,255,${bubble / 100})` : `rgba(16,16,19,${bubble / 100})`;
        const textColor = day ? "#26262b" : "#e9e4da";
        const quoteColor = day ? "#7a2e4d" : "#d8b4c8";
        const metaColor = day ? "#4a4a52" : "#b8b2a6";
        rules.push(`#chat .mes{background:${bubbleBg} !important;border-color:${day ? "rgba(0,0,0,0.08)" : "rgba(255,255,255,0.08)"} !important;}`);
        rules.push(`#chat .mes_block{background:transparent !important;}`);
        rules.push(`#chat .mes_text,#chat .mes_reasoning{color:${textColor} !important;}`);
        rules.push(`#chat .name_text,#chat .timestamp{color:${metaColor} !important;}`);
        rules.push(`#chat .mes_text q{color:${quoteColor} !important;}`);
        if (!day) rules.push(`#chat .mes .avatar img{filter:brightness(0.82);}`);
      }
      let styleEl = doc.getElementById(READING_FONT_STYLE_ID);
      if (rules.length) {
        if (!styleEl) {
          styleEl = doc.createElement("style");
          styleEl.id = READING_FONT_STYLE_ID;
          doc.head.appendChild(styleEl);
        }
        styleEl.textContent = rules.join("\n");
      } else if (styleEl) {
        styleEl.remove();
      }
    }

    function openBeautifyPanel() {
      if (!uiStateLoaded) loadUiState();
      const p$ = parent$();
      const pDoc = parentWin().document;
      const b = normalizeBeautify(uiState.beautify);
      uiState.beautify = b;

      let $overlay = p$(`#${BEAUTIFY_OVERLAY_ID}`);
      if (!$overlay.length) {
        $overlay = p$(`<div id="${BEAUTIFY_OVERLAY_ID}"></div>`);
        pDoc.body.appendChild($overlay[0]);
      }
      const segBtn = (cls, label) => `<button type="button" class="${cls}" style="flex:1; padding:8px; border-radius:8px; border:1px solid color-mix(in srgb, var(--SmartThemeBodyColor) 15%, transparent); background:transparent; color:var(--SmartThemeBodyColor);">${label}</button>`;
      const sliderRow = (label, cls, min, max, val, unit) => `
            <div style="display:flex; align-items:center; gap:10px; margin-bottom:12px;">
              <span style="font-size:0.85em; opacity:0.8; min-width:52px;">${label}</span>
              <input type="range" class="${cls}" min="${min}" max="${max}" step="1" value="${val}" style="flex:1; accent-color:var(--SmartThemeQuoteColor, var(--SmartThemeHyperLinkColor, #4a69bd));">
              <span class="${cls}-val" style="min-width:42px; text-align:right;">${val}${unit}</span>
            </div>`;
      // 面板结构/样式沿用区间面板（真机正常），只换内容；控件按模式显隐
      $overlay
        .html(`
          <div class="qp-beautify-content" style="
            background: color-mix(in srgb, var(--SmartThemeBlurTintColor, #202025) 92%, transparent);
            border: 1px solid color-mix(in srgb, var(--SmartThemeBodyColor) 15%, transparent);
            border-radius: 12px;
            width: 320px;
            max-width: 90vw;
            max-height: 90vh;
            overflow-y: auto;
            padding: 20px;
            color: var(--SmartThemeBodyColor);
            backdrop-filter: blur(var(--SmartThemeBlurStrength));
            box-sizing: border-box;
          ">
            <h5 style="margin:0 0 15px; text-align:center; font-weight:500;">
              <i class="fa-solid fa-wand-magic-sparkles"></i> 美化
            </h5>
            <div style="display:flex; gap:8px; margin-bottom:16px;">
              ${segBtn("qp-beautify-mode-bg", "背景调节")}
              ${segBtn("qp-beautify-mode-dim", "强力调暗")}
            </div>
            <div class="qp-beautify-bg-section">
              <div style="display:flex; align-items:center; justify-content:space-between; margin-bottom:10px;">
                <span><i class="fa-solid fa-image"></i> 背景调节</span>
                <input type="checkbox" class="pt-quick-toggle qp-beautify-bgon" ${b.bgOn ? "checked" : ""}>
              </div>
              <div style="display:flex; gap:8px; margin-bottom:14px;">
                ${segBtn("qp-beautify-preset-day", "☀ 日间")}
                ${segBtn("qp-beautify-preset-night", "☾ 夜间")}
              </div>
              ${sliderRow("背景亮度", "qp-beautify-brightness", 30, 130, b.brightness, "%")}
              ${sliderRow("背景模糊", "qp-beautify-blur", 0, 12, b.blur, "px")}
              ${sliderRow("气泡浓度", "qp-beautify-bubble", 0, 90, b.bubble, "%")}
              <div style="font-size:0.78em; opacity:0.65; margin-bottom:14px;">背景滑杆无反应时（自带背景的主题），切「强力调暗」。</div>
            </div>
            <div class="qp-beautify-dim-section">
              <div style="display:flex; align-items:center; justify-content:space-between; margin-bottom:10px;">
                <span><i class="fa-solid fa-moon"></i> 夜间调暗</span>
                <input type="checkbox" class="pt-quick-toggle qp-beautify-night" ${b.night ? "checked" : ""}>
              </div>
              ${sliderRow("暗度", "qp-beautify-dim", 10, 85, b.dim, "%")}
            </div>
            <div style="display:flex; align-items:center; justify-content:space-between; margin-bottom:10px;">
              <span><i class="fa-solid fa-font"></i> 阅读字号</span>
              <span style="display:flex; align-items:center; gap:8px;">
                <button type="button" class="qp-beautify-font-minus" style="width:32px; height:32px; border-radius:8px; border:1px solid color-mix(in srgb, var(--SmartThemeBodyColor) 15%, transparent); background:color-mix(in srgb, var(--SmartThemeBodyColor) 6%, transparent); color:var(--SmartThemeBodyColor); font-size:16px;">−</button>
                <span class="qp-beautify-font-val" style="min-width:44px; text-align:center;">${b.fontScale}%</span>
                <button type="button" class="qp-beautify-font-plus" style="width:32px; height:32px; border-radius:8px; border:1px solid color-mix(in srgb, var(--SmartThemeBodyColor) 15%, transparent); background:color-mix(in srgb, var(--SmartThemeBodyColor) 6%, transparent); color:var(--SmartThemeBodyColor); font-size:16px;">＋</button>
              </span>
            </div>
            <div class="qp-beautify-preview" style="border:1px solid color-mix(in srgb, var(--SmartThemeBodyColor) 15%, transparent); border-radius:8px; padding:10px 12px; margin-bottom:16px; line-height:1.6; font-size:${15 * b.fontScale / 100}px;">预览：夜色漫过窗棂，她把书翻到最后一页。</div>
            <div style="display:flex; gap:10px;">
              <button type="button" class="qp-beautify-reset" style="flex:1; padding:10px; border-radius:8px; border:1px solid color-mix(in srgb, var(--SmartThemeBodyColor) 15%, transparent); background:color-mix(in srgb, var(--SmartThemeBodyColor) 6%, transparent); color:var(--SmartThemeBodyColor);">恢复默认</button>
              <button type="button" class="qp-beautify-close" style="flex:1; padding:10px; border-radius:8px; border:1px solid color-mix(in srgb, var(--SmartThemeQuoteColor, var(--SmartThemeHyperLinkColor, #4a69bd)) 55%, transparent); background:color-mix(in srgb, var(--SmartThemeQuoteColor, var(--SmartThemeHyperLinkColor, #4a69bd)) 38%, transparent); color:var(--SmartThemeBodyColor);">关闭</button>
            </div>
          </div>
        `)
        .css("display", "flex")
        .css("position", "fixed")
        .css("top", "0")
        .css("left", "0")
        .css("width", "100%")
        .css("height", "100vh")
        .css("background", "rgba(0,0,0,0.35)")
        .css("z-index", "10001")
        .css("align-items", "center")
        .css("justify-content", "center");

      const markSeg = (cls, active) => {
        $overlay.find(cls).css({
          background: active ? "color-mix(in srgb, var(--SmartThemeQuoteColor, var(--SmartThemeHyperLinkColor, #4a69bd)) 25%, transparent)" : "transparent",
          "border-color": active ? "color-mix(in srgb, var(--SmartThemeQuoteColor, var(--SmartThemeHyperLinkColor, #4a69bd)) 55%, transparent)" : "color-mix(in srgb, var(--SmartThemeBodyColor) 15%, transparent)",
          "font-weight": active ? "600" : "400",
        });
      };
      const syncPanel = () => {
        const cur = uiState.beautify;
        const isBg = cur.mode === "bg";
        markSeg(".qp-beautify-mode-bg", isBg);
        markSeg(".qp-beautify-mode-dim", !isBg);
        $overlay.find(".qp-beautify-bg-section").toggle(isBg);
        $overlay.find(".qp-beautify-dim-section").toggle(!isBg);
        $overlay.find(".qp-beautify-bgon").prop("checked", cur.bgOn);
        markSeg(".qp-beautify-preset-day", cur.preset === "day");
        markSeg(".qp-beautify-preset-night", cur.preset === "night");
        $overlay.find(".qp-beautify-brightness").val(cur.brightness);
        $overlay.find(".qp-beautify-brightness-val").text(`${cur.brightness}%`);
        $overlay.find(".qp-beautify-blur").val(cur.blur);
        $overlay.find(".qp-beautify-blur-val").text(`${cur.blur}px`);
        $overlay.find(".qp-beautify-bubble").val(cur.bubble);
        $overlay.find(".qp-beautify-bubble-val").text(`${cur.bubble}%`);
        $overlay.find(".qp-beautify-night").prop("checked", cur.night);
        $overlay.find(".qp-beautify-dim").val(cur.dim);
        $overlay.find(".qp-beautify-dim-val").text(`${cur.dim}%`);
        $overlay.find(".qp-beautify-font-val").text(`${cur.fontScale}%`);
        // 预览行实时反映当前模式的气泡底/字色配对，浓度低时先在这里看清不清楚
        const $prev = $overlay.find(".qp-beautify-preview");
        $prev.css("font-size", `${15 * cur.fontScale / 100}px`);
        if (isBg && cur.bgOn) {
          const day = cur.preset === "day";
          $prev.css({
            background: day ? `rgba(255,255,255,${cur.bubble / 100})` : `rgba(16,16,19,${cur.bubble / 100})`,
            color: day ? "#26262b" : "#e9e4da",
          });
        } else if (!isBg && cur.night) {
          $prev.css({ background: "rgba(16,16,19,0.94)", color: "#e9e4da" });
        } else {
          $prev.css({ background: "transparent", color: "var(--SmartThemeBodyColor)" });
        }
      };
      const update = (patch) => {
        uiState.beautify = normalizeBeautify({ ...uiState.beautify, ...patch });
        applyBeautify();
        syncPanel();
        saveSettings();
      };

      // 每次打开重建 innerHTML，旧控件随之销毁；overlay 本体监听先 off 再 on，不叠加
      $overlay.off("click.beautify").on("click.beautify", function (e) {
        if (e.target === this) $overlay.hide();
      });
      $overlay.find(".qp-beautify-close").on("click", () => $overlay.hide());
      $overlay.find(".qp-beautify-mode-bg").on("click", () => update({ mode: "bg" }));
      $overlay.find(".qp-beautify-mode-dim").on("click", () => update({ mode: "dim" }));
      $overlay.find(".qp-beautify-bgon").on("change", function () {
        update({ bgOn: this.checked });
      });
      // 昼夜预设一键套值并开启背景调节，之后滑杆仍可微调；模糊不随预设变
      $overlay.find(".qp-beautify-preset-day").on("click", () => {
        update({ preset: "day", bgOn: true, brightness: 110, bubble: 65 });
      });
      $overlay.find(".qp-beautify-preset-night").on("click", () => {
        update({ preset: "night", bgOn: true, brightness: 45, bubble: 55 });
      });
      $overlay.find(".qp-beautify-brightness").on("input", function () {
        update({ brightness: Number(this.value), bgOn: true });
      });
      $overlay.find(".qp-beautify-blur").on("input", function () {
        update({ blur: Number(this.value), bgOn: true });
      });
      $overlay.find(".qp-beautify-bubble").on("input", function () {
        update({ bubble: Number(this.value), bgOn: true });
      });
      $overlay.find(".qp-beautify-night").on("change", function () {
        update({ night: this.checked });
      });
      $overlay.find(".qp-beautify-dim").on("input", function () {
        update({ dim: Number(this.value), night: true });
      });
      $overlay.find(".qp-beautify-font-minus").on("click", () => {
        update({ fontScale: uiState.beautify.fontScale - 10 });
      });
      $overlay.find(".qp-beautify-font-plus").on("click", () => {
        update({ fontScale: uiState.beautify.fontScale + 10 });
      });
      // 恢复默认：背景调节 + 夜间预设值 + 字号 100，并直接开启让效果可见；
      // 强力调暗的 night/dim 一并回旧默认（关/35%）
      $overlay.find(".qp-beautify-reset").on("click", () => {
        update({ mode: "bg", preset: "night", bgOn: true, brightness: 45, blur: 0, bubble: 55, night: false, dim: 35, fontScale: 100 });
      });
      syncPanel();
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

        const groups = getGroups(presetName, getPresetSafe(presetName), null);
        if (duplicatedKey && Array.isArray(groups)) {
          groups.forEach((group) => {
            if (!Array.isArray(group.items)) return;
            const idx = group.items.indexOf(promptKey);
            if (idx >= 0) group.items.splice(idx + 1, 0, duplicatedKey);
          });
          persistPresetData(presetName);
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
        const prompt = findPromptByKey(activeData, promptKey) || findPromptByKey(getPresetSafe(presetName), promptKey);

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

        {
          const groups = getGroups(presetName, getPresetSafe(presetName), null);
          groups.forEach((group) => {
            if (Array.isArray(group.items)) group.items = group.items.filter((k) => k !== promptKey);
          });
          groupsCache.set(presetName, groups.filter((g) => g.items.length > 0));
          persistPresetData(presetName);
        }

        manageSelected.delete(promptKey);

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
        const preset = getPresetSafe(targetPresetName);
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
            if (!uiState.quickMenuState) uiState.quickMenuState = {};
            uiState.quickMenuState[targetPresetName] = {
              ...(uiState.quickMenuState[targetPresetName] || {}),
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
      const name = (prompt("请输入分组名称:") || "").trim();
      if (!name) return;
      const groups = getGroups(presetName, getPresetSafe(presetName), null);
      if (groups.some((g) => g.name === name)) { toastr.warning("已有同名分组"); return; }
      groups.push({ id: `qp-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`, name, items: [], collapsed: false, enabled: true, order: groups.length });
      groupsCache.set(presetName, groups);
      persistPresetData(presetName, true);
      renderQuickMenu();
      toastr.success(`已创建分组「${name}」，左滑条目进管理模式，选中后点分组的「移入」`);
    }

    // 把管理模式选中的条目移入目标分组（groupIndex=-1 表示移出分组）
    function assignSelectedToGroup(presetName, groupIndex) {
      if (!manageSelected.size) { toastr.info("先选中条目"); return; }
      const groups = getGroups(presetName, getPresetSafe(presetName), null);
      groups.forEach((g) => { g.items = (g.items || []).filter((k) => !manageSelected.has(k)); });
      if (groupIndex >= 0 && groups[groupIndex]) {
        groups[groupIndex].items = dedupePreserveOrder([...(groups[groupIndex].items || []), ...manageSelected]);
      }
      groupsCache.set(presetName, groups);
      persistPresetData(presetName, true);
      const n = manageSelected.size;
      manageSelected = new Set();
      rangeSelectMode = false;
      rangeAnchorKey = null;
      renderQuickMenu();
      toastr.success(groupIndex >= 0 ? `已移入 ${n} 项` : `已移出分组 ${n} 项`);
    }

    // 重命名分组：只改名，id/条目不变，三格式同步落盘
    function renameGroup(presetName, groupIndex) {
      const groups = getGroups(presetName, getPresetSafe(presetName), null);
      const group = groups[groupIndex];
      if (!group) return;
      const name = (prompt("请输入新的分组名称:", group.name) || "").trim();
      if (!name || name === group.name) return;
      if (groups.some((g, i) => i !== groupIndex && g.name === name)) { toastr.warning("已有同名分组"); return; }
      group.name = name;
      groupsCache.set(presetName, groups);
      persistPresetData(presetName, true);
      renderQuickMenu();
      toastr.success(`已重命名为「${name}」`);
    }

    // 删除分组：只删分组，条目回未分组，三格式同步落盘
    function deleteGroup(presetName, groupIndex) {
      const groups = getGroups(presetName, getPresetSafe(presetName), null);
      const group = groups[groupIndex];
      if (!group) return;
      const n = (group.items || []).length;
      if (!window.confirm(`确定删除分组「${group.name}」吗？组内 ${n} 个条目不会被删除，会回到未分组。`)) return;
      groups.splice(groupIndex, 1);
      groups.forEach((g, i) => { g.order = i; });
      groupsCache.set(presetName, groups);
      persistPresetData(presetName, true);
      renderQuickMenu();
      toastr.success(`已删除分组「${group.name}」`);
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

      // 重渲染前锚定当前位置：记录内容区 scrollTop + 第一个可见条目相对内容区
      // 顶部的偏移，渲染后按锚点条目纠正，进出管理模式/移入移出不跳顶。
      const $oldContent = $menu.find(".pt-quick-menu-content");
      let scrollAnchor = null;
      if ($oldContent.length && $oldContent.find(".pt-quick-item").length) {
        const contentEl = $oldContent[0];
        const contentTop = contentEl.getBoundingClientRect().top;
        let anchorKey = null, anchorDelta = 0;
        $oldContent.find(".pt-quick-item").each(function () {
          const r = this.getBoundingClientRect();
          if (r.bottom > contentTop) {
            anchorKey = p$(this).data("prompt-key");
            anchorDelta = r.top - contentTop;
            return false;
          }
        });
        scrollAnchor = { scrollTop: $oldContent.scrollTop(), anchorKey, anchorDelta };
      }

      const loadedName = parentWin().TavernHelper.getLoadedPresetName();
      const activeData = parentWin().TavernHelper.getPreset("in_use");
      const loadedPresetData = getPresetSafe(loadedName) || activeData;


      // --- 顶部栏：左边工具按钮 + 右边预设选择器 ---
      $menu.html(`
        <div class="pt-quick-topbar">
          <div class="pt-quick-topbar-tools">
            <button class="pt-quick-create-group-btn pt-action-btn" type="button" title="新建分组">
              <i class="fa-solid fa-folder-plus"></i>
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
          <div class="pt-quick-manage-row">
            <span class="pt-quick-manage-text">${manageSelected.size > 0 ? `已选${manageSelected.size}项，点分组「移入」或目标位置移动` : '选中条目后点分组「移入」'}</span>
            <div class="pt-quick-manage-btns">
              <button class="pt-quick-manage-cancel" type="button" ${manageSelected.size > 0 ? '' : 'disabled'}>取消选择</button>
              <button class="pt-quick-manage-exit" type="button">退出管理</button>
            </div>
          </div>
          <div class="pt-quick-manage-row pt-quick-batch-row">
            <button class="pt-quick-batch-btn" data-batch="ungrouped" type="button">全选未分组</button>
            <button class="pt-quick-batch-btn" data-batch="invert" type="button">反选</button>
            <button class="pt-quick-batch-btn ${rangeSelectMode ? 'active' : ''}" data-batch="range" type="button">${rangeSelectMode ? (rangeAnchorKey ? '点终点条目' : '点起点条目') : '区间选择'}</button>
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
      lastRenderKeys = allKeys.slice();

      // --- 分组（先同步柏宝箱运行时改动，再读；顺序仍按当前 in_use） ---
      await refreshRuntimeGroups(loadedName, loadedPresetData, allKeys);
      const groups = getGroups(loadedName, loadedPresetData, allKeys);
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
      const promptMap = new Map();
      allPrompts.forEach((pr) => { const k = getPromptKey(pr); if (k && !promptMap.has(k)) promptMap.set(k, pr); });

      const renderItem = (key, prompt) => {
        const isManageSelected = manageSelected.has(key);
        const isBuiltin = isBuiltinPrompt(prompt);
        const selectedClass = isManageSelected ? "pt-quick-item-manage-selected" : "";

        if (manageMode) {
          return `<div class="pt-quick-item ${selectedClass}" data-prompt-key="${escapeHtml(key)}">
            <span class="pt-quick-item-name" data-prompt-key="${escapeHtml(key)}" data-preset-name="${escapeHtml(loadedName)}">${escapeHtml(prompt.name || prompt.identifier || "未命名")}</span>
            ${isBuiltin ? '<span class="pt-builtin-badge"><i class="fa-solid fa-cube"></i></span>' : ''}
            <button class="pt-quick-copy-btn" data-prompt-key="${escapeHtml(key)}" type="button" title="复制条目">
              <i class="fa-solid fa-copy"></i>
            </button>
            ${!isBuiltin ? `
            <button class="pt-quick-delete-btn" data-prompt-key="${escapeHtml(key)}" type="button" title="删除条目">
              <i class="fa-solid fa-trash"></i>
            </button>` : ""}
            <button class="pt-quick-select-btn ${isManageSelected ? 'active' : ''}" data-prompt-key="${escapeHtml(key)}" type="button" title="选中">
              <i class="fa-solid ${isManageSelected ? 'fa-square-check' : 'fa-square'}"></i>
            </button>
          </div>`;
        } else {
          return `<div class="pt-quick-item" data-prompt-key="${escapeHtml(key)}">
            <span class="pt-quick-item-name" data-prompt-key="${escapeHtml(key)}" data-preset-name="${escapeHtml(loadedName)}">${escapeHtml(prompt.name || prompt.identifier || "未命名")}</span>
            ${isBuiltin ? '<span class="pt-builtin-badge"><i class="fa-solid fa-cube"></i></span>' : ''}
            <input type="checkbox" class="pt-quick-toggle" data-prompt-key="${escapeHtml(key)}" ${prompt.enabled ? "checked" : ""}/>
          </div>`;
        }
      };

      if (groups.length) {
        // 段落式渲染：沿预设原始顺序走一遍，未分组条目在原位置成段展示，
        // 不再统一堆到底部；分组整块出现在其第一个条目的位置。
        // 非连续分组（组内条目被未分组条目隔开）时整块在首条目处出现，
        // 后面的未分组段紧随其后，组内其余条目已在整块里、遍历到时跳过。
        // data-group-index 仍是排序后 groups 数组的下标，与事件处理一致。
        const renderGroupBlock = (group, index) => {
          let inner = "";
          (group.items || []).forEach(key => {
            const p = promptMap.get(key);
            if (!p) return;
            inner += renderItem(key, p);
          });

          if (!inner) inner = '<span class="pt-quick-menu-placeholder">空分组（管理模式选中条目后点「移入」）</span>';

          return `
            <div class="pt-quick-group" data-preset-name="${escapeHtml(loadedName)}" data-group-index="${index}">
              <div class="pt-quick-group-header ${group.collapsed ? "collapsed" : ""}">
                <div class="pt-quick-group-title"><span>${escapeHtml(group.name)}</span></div>
                <div class="pt-quick-group-actions">
                  ${manageMode ? `<button class="pt-quick-group-icon-btn pt-quick-group-rename-btn" data-group-index="${index}" type="button" title="重命名分组"><i class="fa-solid fa-pen"></i></button><button class="pt-quick-group-icon-btn pt-quick-group-delete-btn" data-group-index="${index}" type="button" title="删除分组（条目不删）"><i class="fa-solid fa-trash"></i></button><button class="pt-quick-group-assign-btn" data-group-index="${index}" type="button">移入</button>` : ''}
                  <span class="pt-quick-group-toggle-all-btn" title="全部开启/关闭" style="visibility:${manageMode ? 'hidden' : 'visible'}"><i class="fa-regular fa-square pt-quick-group-toggle-all"></i></span>
                  <i class="fa-solid fa-chevron-down ${group.collapsed ? "fa-rotate-270" : ""}"></i>
                </div>
              </div>
              <div class="pt-quick-group-body ${group.collapsed ? "collapsed" : ""}">${inner}</div>
            </div>
          `;
        };

        const renderUngroupedSegment = (keys) => {
          let inner = "";
          keys.forEach(key => {
            const p = promptMap.get(key);
            if (!p) return;
            inner += renderItem(key, p);
          });
          if (!inner) return "";
          return `<div class="pt-quick-divider">未分组${manageMode ? ' <button class="pt-quick-group-assign-btn" data-group-index="-1" type="button">移出分组</button>' : ''}</div>${inner}`;
        };

        const keyToGroupIndex = new Map();
        groups.forEach((group, index) => {
          (group.items || []).forEach(key => {
            if (!keyToGroupIndex.has(key)) keyToGroupIndex.set(key, index);
          });
        });

        const ungroupedKeys = allKeys.filter(k => !groupedKeySet.has(k));
        lastUngroupedKeys = ungroupedKeys.slice();

        const emittedGroups = new Set();
        let pendingUngrouped = [];
        const flushUngrouped = () => {
          if (!pendingUngrouped.length) return;
          itemsHtml += renderUngroupedSegment(pendingUngrouped);
          pendingUngrouped = [];
        };

        allKeys.forEach(key => {
          const groupIndex = keyToGroupIndex.get(key);
          if (groupIndex === undefined) {
            pendingUngrouped.push(key);
            return;
          }
          if (emittedGroups.has(groupIndex)) return;
          flushUngrouped();
          itemsHtml += renderGroupBlock(groups[groupIndex], groupIndex);
          emittedGroups.add(groupIndex);
        });
        flushUngrouped();

        // 空分组（及条目不在当前列表的分组）没有原始位置，统一放最后
        groups.forEach((group, index) => {
          if (!emittedGroups.has(index)) itemsHtml += renderGroupBlock(group, index);
        });
      } else {
        lastUngroupedKeys = allKeys.slice();
        allPrompts.forEach(prompt => {
          const key = getPromptKey(prompt);
          if (!key) return;
          itemsHtml += renderItem(key, prompt);
        });
      }

      // 可见条目 = 展开组内条目 + 未分组（无分组时全部）；批量选择只作用于可见
      if (groups.length) {
        const visibleSet = new Set(lastUngroupedKeys);
        groups.forEach((g) => { if (!g.collapsed) (g.items || []).forEach((k) => visibleSet.add(k)); });
        lastVisibleKeys = allKeys.filter((k) => visibleSet.has(k));
      } else {
        lastVisibleKeys = allKeys.slice();
      }

      $content.html(itemsHtml || '<span class="pt-quick-menu-placeholder">暂无条目</span>');
      applyFontSize();
      if (!manageMode) updateAllQuickMenuIcons();

      // 恢复滚动：优先保持重渲染前的位置（锚点条目纠正），
      // 其次一次性 anchorKey（编辑/复制后定位，用完即清），最后上次保存位置。
      const st = uiState.quickMenuState?.[loadedName];
      if (scrollAnchor) {
        $content.scrollTop(scrollAnchor.scrollTop);
        if (scrollAnchor.anchorKey) {
          const $a = $content.find(`.pt-quick-item[data-prompt-key="${String(scrollAnchor.anchorKey).replace(/"/g, '\\"')}"]`).first();
          if ($a.length && $a.is(":visible")) {
            const delta = $a[0].getBoundingClientRect().top
              - $content[0].getBoundingClientRect().top - scrollAnchor.anchorDelta;
            if (Math.abs(delta) > 1) $content.scrollTop($content.scrollTop() + delta);
          }
        }
      } else if (st?.anchorKey) {
        const $anchor = $content.find(`.pt-quick-item-name[data-prompt-key="${String(st.anchorKey).replace(/"/g, '\\"')}"]`).first();
        if ($anchor.length) $anchor[0].scrollIntoView({ block: "center" });
        else if (Number.isFinite(st.scrollTop)) $content.scrollTop(st.scrollTop);
        delete st.anchorKey;
      } else if (Number.isFinite(st?.scrollTop)) {
        $content.scrollTop(st.scrollTop);
      }

      $content.off("scroll.ptQuick").on("scroll.ptQuick", () => {
        if (!uiState.quickMenuState) uiState.quickMenuState = {};
        const prev = uiState.quickMenuState[loadedName] || {};
        uiState.quickMenuState[loadedName] = { ...prev, scrollTop: $content.scrollTop() };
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
        const loadedName = parentWin().TavernHelper.getLoadedPresetName();
        let html = "";
        for (const name of getPresetNamesSafe()) {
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

      // --- 新建分组 ---
      $body.on("click.ptEvent", `#${QUICK_MENU_ID} .pt-quick-create-group-btn`, function (e) {
        e.preventDefault(); e.stopPropagation();
        createGroup(parentWin().TavernHelper.getLoadedPresetName());
      });


      // --- 管理模式：移入/移出分组 ---
      $body.on("click.ptEvent", `#${QUICK_MENU_ID} .pt-quick-group-assign-btn`, function (e) {
        e.preventDefault(); e.stopPropagation();
        assignSelectedToGroup(parentWin().TavernHelper.getLoadedPresetName(), Number(p$(this).data("group-index")));
      });

      // --- 管理模式：分组重命名/删除 ---
      $body.on("click.ptEvent", `#${QUICK_MENU_ID} .pt-quick-group-rename-btn`, function (e) {
        e.preventDefault(); e.stopPropagation();
        renameGroup(parentWin().TavernHelper.getLoadedPresetName(), Number(p$(this).data("group-index")));
      });
      $body.on("click.ptEvent", `#${QUICK_MENU_ID} .pt-quick-group-delete-btn`, function (e) {
        e.preventDefault(); e.stopPropagation();
        deleteGroup(parentWin().TavernHelper.getLoadedPresetName(), Number(p$(this).data("group-index")));
      });

      // 批量选择后原地刷新选中态（不重渲染，布局不动）
      function refreshManageSelectionUI() {
        const $menu = p$(`#${QUICK_MENU_ID}`);
        $menu.find(".pt-quick-item").each(function () {
          const key = p$(this).data("prompt-key");
          const sel = manageSelected.has(key);
          p$(this).toggleClass("pt-quick-item-manage-selected", sel);
          p$(this).find(".pt-quick-select-btn").toggleClass("active", sel)
            .find("i").attr("class", `fa-solid ${sel ? "fa-square-check" : "fa-square"}`);
        });
        const $hint = $menu.find(".pt-quick-manage-hint");
        $hint.find(".pt-quick-manage-text").text(
          rangeSelectMode
            ? (rangeAnchorKey ? "区间选择：点最后一个条目" : "区间选择：点第一个条目")
            : (manageSelected.size > 0 ? `已选${manageSelected.size}项，点分组「移入」或目标位置移动` : "选中条目后点分组「移入」")
        );
        $hint.find(".pt-quick-manage-cancel").prop("disabled", manageSelected.size === 0);
        const $rangeBtn = $hint.find('.pt-quick-batch-btn[data-batch="range"]');
        $rangeBtn.toggleClass("active", rangeSelectMode)
          .text(rangeSelectMode ? (rangeAnchorKey ? "点终点条目" : "点起点条目") : "区间选择");
      }

      // --- 管理模式：批量选择（全选未分组/反选/区间） ---
      $body.on("click.ptEvent", `#${QUICK_MENU_ID} .pt-quick-batch-btn`, function (e) {
        e.preventDefault(); e.stopPropagation();
        const kind = p$(this).data("batch");
        if (kind === "ungrouped") {
          lastUngroupedKeys.forEach((k) => manageSelected.add(k));
        } else if (kind === "invert") {
          lastVisibleKeys.forEach((k) => {
            if (manageSelected.has(k)) manageSelected.delete(k); else manageSelected.add(k);
          });
        } else if (kind === "range") {
          rangeSelectMode = !rangeSelectMode;
          rangeAnchorKey = null;
        }
        refreshManageSelectionUI();
      });

      // --- 管理模式：取消选择（原地更新） ---
      $body.on("click.ptEvent", `#${QUICK_MENU_ID} .pt-quick-manage-cancel`, function (e) {
        e.preventDefault();
        e.stopPropagation();
        manageSelected = new Set();
        rangeAnchorKey = null;
        const $menu = p$(`#${QUICK_MENU_ID}`);
        $menu.find(".pt-quick-item-manage-selected").removeClass("pt-quick-item-manage-selected");
        $menu.find(".pt-quick-select-btn.active").removeClass("active").find("i").attr("class", "fa-solid fa-square");
        $menu.find(".pt-quick-manage-text").text("选中条目后点击目标移动");
        p$(this).prop("disabled", true);
      });

      // --- 管理模式：退出 ---
      $body.on("click.ptEvent", `#${QUICK_MENU_ID} .pt-quick-manage-exit`, async function (e) {
        e.preventDefault();
        e.stopPropagation();
        manageMode = false;
        manageSelected = new Set();
        rangeSelectMode = false;
        rangeAnchorKey = null;
        await renderQuickMenu();
      });

      // --- 管理模式：选中按钮（原地更新 DOM，不重渲染，按钮不增删防误触） ---
      $body.on("click.ptEvent", `#${QUICK_MENU_ID} .pt-quick-select-btn`, function (e) {
        e.preventDefault();
        e.stopPropagation();
        const key = p$(this).data("prompt-key");
        if (rangeSelectMode) {
          if (!rangeAnchorKey) {
            rangeAnchorKey = key;
            manageSelected.add(key);
          } else {
            const i0 = lastVisibleKeys.indexOf(rangeAnchorKey);
            const i1 = lastVisibleKeys.indexOf(key);
            if (i0 !== -1 && i1 !== -1) {
              lastVisibleKeys.slice(Math.min(i0, i1), Math.max(i0, i1) + 1)
                .forEach((k) => manageSelected.add(k));
            } else {
              manageSelected.add(key);
            }
            rangeAnchorKey = null;
            rangeSelectMode = false;
          }
          refreshManageSelectionUI();
          return;
        }
        const nowSelected = !manageSelected.has(key);
        if (nowSelected) manageSelected.add(key); else manageSelected.delete(key);
        refreshManageSelectionUI();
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
          if (!uiState.quickMenuState) uiState.quickMenuState = {};
          uiState.quickMenuState[loadedName] = {
            ...(uiState.quickMenuState[loadedName] || {}),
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

      // --- 管理模式：点击条目移动 ---
      $body.on("click.ptEvent", `#${QUICK_MENU_ID} .pt-quick-item`, async function (e) {
        if (!manageMode) return;
        if (p$(e.target).closest(".pt-quick-copy-btn, .pt-quick-delete-btn, .pt-quick-select-btn, .pt-quick-item-name").length) return;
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
        const promptKey = p$(this).data("prompt-key"),
          presetName = p$(this).data("preset-name");

        const $content = p$(`#${QUICK_MENU_ID} .pt-quick-menu-content`);
        if (!uiState.quickMenuState) uiState.quickMenuState = {};
        uiState.quickMenuState[presetName] = {
          scrollTop: $content.length ? $content.scrollTop() : 0,
          anchorKey: promptKey,
        };
        saveSettings();

        openPromptEditor(promptKey, presetName);
      });

      // --- 分组折叠 ---
      $body.on("click.ptEvent", `#${QUICK_MENU_ID} .pt-quick-group-header`, function (e) {
        if (p$(e.target).closest(".pt-quick-group-toggle-all-btn, .pt-quick-group-assign-btn, .pt-quick-group-rename-btn, .pt-quick-group-delete-btn").length) return;
        const $group = p$(this).closest(".pt-quick-group");
        const presetName = $group.data("preset-name");
        p$(this).toggleClass("collapsed").find(".fa-chevron-down").toggleClass("fa-rotate-270");
        p$(this).next(".pt-quick-group-body").toggleClass("collapsed");
        const groupName = p$(this).find(".pt-quick-group-title span").text().trim();
        const isCollapsed = p$(this).hasClass("collapsed");
        if (groupName && presetName) {
          if (!uiState.groupCollapseState) uiState.groupCollapseState = {};
          if (!uiState.groupCollapseState[presetName]) uiState.groupCollapseState[presetName] = {};
          uiState.groupCollapseState[presetName][groupName] = isCollapsed;
          saveUiState();
          const cached = groupsCache.get(presetName)?.find((g) => g.name === groupName);
          if (cached) cached.collapsed = isCollapsed;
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

      loadLegacySettings();
      loadUiState();
      applyBeautify();
      // 迁移放后台，不阻塞轮盘/面板初始化
      setTimeout(() => { migrateLegacySettings(); }, 1200);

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
  --pt-item-selected-bg: color-mix(in srgb, var(--pt-accent) 25%, transparent);
  --pt-accent: var(--SmartThemeQuoteColor, var(--SmartThemeHyperLinkColor, #4a69bd));
  --pt-header-bg: color-mix(in srgb, var(--SmartThemeBodyColor, #fff) 8%, transparent);
  --pt-accent-wash: color-mix(in srgb, var(--pt-accent) 14%, transparent);
  --pt-accent-wash-strong: color-mix(in srgb, var(--pt-accent) 25%, transparent);
  --pt-accent-wash-stronger: color-mix(in srgb, var(--pt-accent) 38%, transparent);
  --pt-accent-border: color-mix(in srgb, var(--pt-accent) 55%, transparent);
}
.preset-tagger-quick-overlay, .pt-overlay { display:none; position:fixed; top:0; left:0; width:100%; height:100vh; background:rgba(0,0,0,0.5); z-index:10001; align-items:center; justify-content:center; }
#preset-tagger-quick-menu { background:var(--pt-bg); backdrop-filter:blur(16px); border:1px solid var(--pt-border-color); border-radius:12px; z-index:10002; width:360px; max-width:85vw; max-height:80vh; display:flex; flex-direction:column; color:var(--pt-text-color); font-size:14px; }
.pt-quick-topbar { flex-shrink:0; padding:8px 10px; border-bottom:1px solid var(--pt-border-color); display:flex; align-items:center; gap:6px; position:relative; }
.pt-quick-preset-btn { flex:1; display:flex; align-items:center; gap:6px; padding:6px 8px; border-radius:8px; border:1px solid var(--pt-border-color); background:var(--pt-header-bg); color:var(--pt-text-color); cursor:pointer; min-width:0; }
.pt-quick-preset-btn:hover { background:var(--pt-item-hover-bg); border-color:var(--pt-accent-border); }
.pt-quick-preset-name { flex:1; text-align:left; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
.pt-quick-preset-arrow { color:var(--pt-text-color-light); transition:transform 0.2s; flex-shrink:0; }
.pt-quick-preset-dropdown { max-height:40vh; overflow-y:auto; border:1px solid var(--pt-border-color); border-radius:8px; background:var(--pt-bg); backdrop-filter:blur(16px); position:absolute; top:100%; left:0; right:0; z-index:10; margin-top:2px; }
.pt-quick-preset-dropdown-item { padding:10px 12px; cursor:pointer; border-bottom:1px solid var(--pt-border-color); transition:background 0.15s; }
.pt-quick-preset-dropdown-item:hover { background:var(--pt-item-hover-bg); }
.pt-quick-preset-dropdown-item:last-child { border-bottom:none; }
.pt-quick-preset-dropdown-item.pt-current { background:var(--pt-item-selected-bg); font-weight:600; border-left:3px solid var(--pt-accent-border); }
.pt-quick-topbar-tools { display:flex; gap:4px; flex-shrink:0; }
.pt-quick-manage-hint { flex-shrink:0; padding:6px 10px; min-height:34px; box-sizing:border-box; background:color-mix(in srgb, var(--pt-accent) 22%, var(--pt-bg)); color:var(--pt-text-color); border-bottom:1px solid var(--pt-border-color); font-size:0.85em; display:flex; align-items:center; justify-content:space-between; gap:8px; }
.pt-quick-manage-btns { display:flex; gap:6px; flex-shrink:0; }
.pt-quick-manage-hint { flex-direction:column; align-items:stretch; }
.pt-quick-manage-row { display:flex; align-items:center; justify-content:space-between; gap:8px; min-height:26px; }
.pt-quick-batch-row { justify-content:flex-start; }
.pt-quick-batch-btn { flex:1 1 0; min-width:0; padding:5px 6px; border:1px solid var(--pt-border-color); border-radius:6px; background:var(--pt-header-bg); color:var(--pt-text-color); cursor:pointer; font-size:0.82em; white-space:nowrap; }
.pt-quick-batch-btn:hover { background:var(--pt-item-hover-bg); }
.pt-quick-batch-btn.active { background:var(--pt-accent-wash-strong); color:var(--SmartThemeBodyColor); border-color:var(--pt-accent-border); }
.pt-quick-manage-cancel { padding:2px 10px; border:1px solid var(--pt-border-color); border-radius:4px; background:transparent; color:var(--pt-text-color); cursor:pointer; font-size:0.8em; }
.pt-quick-manage-cancel:disabled { opacity:0.35; cursor:default; }
.pt-quick-manage-cancel:hover:not(:disabled) { background:var(--pt-item-hover-bg); }
.pt-quick-manage-exit { padding:2px 10px; border:1px solid var(--pt-border-color); border-radius:4px; background:transparent; color:var(--pt-text-color); cursor:pointer; font-size:0.8em; }
.pt-quick-manage-exit:hover { background:var(--pt-item-hover-bg); }
.pt-quick-menu-content { padding:15px; overflow-y:auto; flex:1 1 auto; min-height:0; }
.pt-quick-group { margin-bottom:10px; border:1px solid var(--pt-border-color); border-radius:10px; overflow:hidden; background:color-mix(in srgb, var(--SmartThemeBodyColor, #fff) 3%, transparent); }
.pt-quick-group-header { padding:10px 12px; background:var(--pt-header-bg); border-bottom:1px solid var(--pt-border-color); font-weight:600; display:flex; justify-content:space-between; align-items:center; cursor:pointer; }
.pt-quick-group-header.collapsed { border-radius:8px; }
.pt-quick-group-title { display:flex; align-items:center; flex-grow:1; min-width:0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
.pt-quick-group-actions { display:flex; align-items:center; gap:6px; flex-shrink:0; }
.pt-quick-group-toggle-all-btn { display:inline-flex; align-items:center; justify-content:center; width:24px; height:24px; border-radius:4px; border:1px solid var(--pt-border-color); background:transparent; cursor:pointer; transition:all 0.15s; }
.pt-quick-group-toggle-all-btn:hover { border-color:var(--pt-accent-border); background:var(--pt-item-hover-bg); }
.pt-quick-group-toggle-all-btn .pt-quick-group-toggle-all { font-size:14px; color:var(--pt-text-color-light); }
.pt-quick-group-toggle-all-btn:hover .pt-quick-group-toggle-all { color:var(--pt-accent); }
.pt-quick-group-toggle-all-btn.pt-all-checked { background:var(--pt-accent-wash-strong); border-color:var(--pt-accent-border); }
.pt-quick-group-toggle-all-btn.pt-all-checked .pt-quick-group-toggle-all { color:var(--SmartThemeBodyColor); }
.pt-quick-group-toggle-all-btn.pt-partial-checked { background:color-mix(in srgb, var(--pt-accent) 30%, transparent); border-color:var(--pt-accent-border); }
.pt-quick-group-toggle-all-btn.pt-partial-checked .pt-quick-group-toggle-all { color:var(--pt-accent); }
.pt-quick-group-body { padding:8px; }
.pt-quick-group-body.collapsed { display:none; }
.pt-quick-item { display:flex; align-items:center; justify-content:space-between; padding:8px 10px; margin-bottom:6px; background:var(--pt-item-bg); border-radius:6px; transition:background 0.2s; }
.pt-quick-item:hover { background:var(--pt-item-hover-bg); }
.pt-quick-item:last-child { margin-bottom:0; }
.pt-quick-item-name { flex-grow:1; cursor:pointer; margin-right:10px; transition:color 0.2s; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
.pt-quick-item-name:hover { color:var(--pt-accent); }
.pt-quick-group-icon-btn { width:26px; height:26px; flex-shrink:0; border:1px solid var(--pt-border-color); border-radius:4px; background:transparent; color:var(--pt-text-color-light); cursor:pointer; display:inline-flex; align-items:center; justify-content:center; font-size:12px; padding:0; }
.pt-quick-group-icon-btn:hover { color:var(--pt-accent); border-color:var(--pt-accent-border); }
.pt-quick-group-delete-btn:hover { color:var(--SmartThemeEmColor, var(--pt-accent)); border-color:color-mix(in srgb, var(--SmartThemeEmColor, var(--pt-accent)) 55%, transparent); }
.pt-quick-group-assign-btn { padding:2px 10px; border:1px solid var(--pt-accent-border); border-radius:4px; background:transparent; color:var(--pt-accent); cursor:pointer; font-size:0.8em; }
.pt-quick-divider { font-size:0.85em; color:var(--pt-text-color-light); margin:12px 0 8px; font-weight:600; text-transform:uppercase; letter-spacing:1px; }
.pt-quick-menu-placeholder { color:var(--pt-text-color-light); text-align:center; padding:20px; display:block; }
.pt-quick-item-manage-selected { background:var(--pt-accent-wash-strong) !important; color:var(--pt-text-color); }
.pt-quick-item-manage-selected .pt-quick-item-name { color:var(--pt-text-color); font-weight:600; }
.pt-quick-item-manage-selected .pt-builtin-badge { color:var(--pt-text-color-light); }
.pt-quick-copy-btn, .pt-quick-delete-btn, .pt-quick-select-btn { background:none; border:1px solid var(--pt-border-color); color:var(--pt-text-color-light); width:26px; height:26px; border-radius:4px; cursor:pointer; display:flex; align-items:center; justify-content:center; font-size:12px; margin-left:4px; transition:all 0.15s; flex-shrink:0; }
.pt-quick-copy-btn:hover { color:var(--pt-accent); border-color:var(--pt-accent); }
.pt-quick-delete-btn:hover { color:var(--SmartThemeEmColor, var(--pt-accent)); border-color:color-mix(in srgb, var(--SmartThemeEmColor, var(--pt-accent)) 55%, transparent); }
.pt-quick-select-btn.active { background:var(--pt-accent-wash-strong); color:var(--SmartThemeBodyColor); border-color:var(--pt-accent-border); }
.pt-action-btn { min-width:28px; height:28px; border-radius:4px; border:1px solid var(--pt-border-color); background:transparent; color:var(--pt-text-color-light); cursor:pointer; display:flex; align-items:center; justify-content:center; transition:all 0.2s ease; font-size:13px; padding:0 6px; }
.pt-action-btn:hover { background:var(--pt-item-hover-bg); border-color:var(--pt-accent-border); color:var(--pt-accent); }
.pt-action-btn.active { background:var(--pt-accent-wash-strong); color:var(--SmartThemeBodyColor); border-color:var(--pt-accent-border); }
.pt-builtin-badge { color:var(--pt-text-color-light); font-size:11px; margin-right:6px; flex-shrink:0; }
.pt-quick-toggle { width:36px; height:20px; appearance:none; -webkit-appearance:none; background:var(--pt-border-color); border-radius:10px; position:relative; cursor:pointer; transition:background 0.2s; flex-shrink:0; }
.pt-quick-toggle:checked { background:var(--pt-accent-wash-stronger); }
.pt-quick-toggle::before { content:''; position:absolute; width:16px; height:16px; border-radius:50%; background:var(--SmartThemeBodyColor); top:2px; left:2px; transition:transform 0.2s; }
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
.pt-editor-field input:focus, .pt-editor-field textarea:focus { outline:none; border-color:var(--pt-accent-border); }
.pt-editor-field-content { flex-grow:1; display:flex; flex-direction:column; }
.pt-editor-textarea { min-height:200px; resize:vertical; font-family:monospace; line-height:1.5; }
.pt-editor-footer { padding:12px 16px; border-top:1px solid var(--pt-border-color); display:flex; justify-content:flex-end; }
.pt-btn-save { padding:8px 24px; background:var(--pt-accent-wash-stronger); color:var(--SmartThemeBodyColor); border:1px solid var(--pt-accent-border); border-radius:6px; cursor:pointer; font-size:14px; transition:opacity 0.2s; }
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
      settings: () => uiState,
      saveSettings,
      openBeautifyPanel,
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
          border:1px solid color-mix(in srgb, var(--SmartThemeBodyColor) 15%, transparent);
          border-radius:8px;
          background: color-mix(in srgb, var(--SmartThemeBlurTintColor, #202025) 92%, transparent);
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
            background: color-mix(in srgb, var(--SmartThemeBlurTintColor, #202025) 92%, transparent);
            border: 1px solid color-mix(in srgb, var(--SmartThemeBodyColor) 15%, transparent);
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
              border:1px solid color-mix(in srgb, var(--SmartThemeBodyColor) 15%, transparent);
              background: color-mix(in srgb, var(--SmartThemeBodyColor) 6%, transparent);
              color: var(--SmartThemeBodyColor);
              font-size:16px;
              text-align:center;
              margin-bottom:15px;
              box-sizing:border-box;
            ">
            <div class="msg-range-buttons" style="display:flex; gap:10px;">
              <button class="msg-range-btn-reset" type="button" style="flex:1; padding:10px; border-radius:8px; border:1px solid color-mix(in srgb, var(--SmartThemeBodyColor) 15%, transparent); background:color-mix(in srgb, var(--SmartThemeBodyColor) 6%, transparent); color:var(--SmartThemeBodyColor);">恢复默认</button>
              <button class="msg-range-btn-confirm" type="button" style="flex:1; padding:10px; border-radius:8px; border:1px solid color-mix(in srgb, var(--SmartThemeQuoteColor, var(--SmartThemeHyperLinkColor, #4a69bd)) 55%, transparent); background:color-mix(in srgb, var(--SmartThemeQuoteColor, var(--SmartThemeHyperLinkColor, #4a69bd)) 38%, transparent); color:var(--SmartThemeBodyColor);">确定</button>
            </div>
            <div class="msg-range-buttons" style="display:flex; gap:10px; margin-top:10px;">
              <button class="msg-range-btn-bookmarks" type="button" style="flex:1; padding:10px; border-radius:8px; border:1px solid color-mix(in srgb, var(--SmartThemeBodyColor) 15%, transparent); background:color-mix(in srgb, var(--SmartThemeQuoteColor, var(--SmartThemeHyperLinkColor, #4a69bd)) 14%, transparent); color:var(--SmartThemeBodyColor);"><i class="fa-solid fa-bookmark"></i> 收藏书签</button>
              <button class="msg-range-btn-hidden" type="button" style="flex:1; padding:10px; border-radius:8px; border:1px solid color-mix(in srgb, var(--SmartThemeBodyColor) 15%, transparent); background:color-mix(in srgb, var(--SmartThemeQuoteColor, var(--SmartThemeHyperLinkColor, #4a69bd)) 14%, transparent); color:var(--SmartThemeBodyColor);">查看隐藏楼层</button>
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
      // 不自动聚焦，避免打开区间面板就弹键盘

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
        .find(".msg-range-btn-bookmarks")
        .off("click")
        .on("click", function () {
          $overlay.hide();
          Bookmarks.openList();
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
  // Module 4: Bookmarks (收藏书签)
  // =========================================================
  const Bookmarks = (() => {
    const OVERLAY_ID = "qp-bookmark-overlay";
    const PANEL_ID = "qp-bookmark-panel";
    const PAGE_SIZE = 5;
    let repositionPanel = null; // openList 注入：列表高度变化后重新贴底定位
    let page = 1;
    let keyword = "";

    function chatKey() {
      const ctx = getContext();
      return String(ctx?.chatId || ctx?.chat_metadata?.chat_id || ctx?.characterId || "default");
    }

    // v1.4.1: 书签只存 chatMetadata（随聊天文件，换浏览器/设备打开同一
    // 聊天可同步查看），不再存浏览器 localStorage。旧版 localStorage 副本
    // 首次加载时迁移合并进 chatMetadata 后删除该键，之后只读写
    // chatMetadata 并顺手清理残留键。取消收藏写墓碑（_deleted）防旧
    // 副本/旧聊天文件把已取消书签“复活”。
    let openListEl = null; // 面板开着时 toggle 立即刷新列表
    function localKey() { return `quickPlatter_bookmarks_${chatKey()}`; }
    function readMetaRaw() {
      try {
        const v = getContext()?.chatMetadata?.quickPlatterBookmarks;
        return Array.isArray(v) ? v : null;
      } catch (e) { return null; }
    }
    function mergeRaw(a, b) {
      const map = new Map();
      for (const entry of [...(a || []), ...(b || [])]) {
        if (!entry || entry.mesid == null) continue;
        const key = String(entry.mesid);
        const prev = map.get(key);
        if (!prev || (entry.time || 0) > (prev.time || 0) ||
            ((entry.time || 0) === (prev.time || 0) && entry.html && !prev.html)) {
          map.set(key, entry);
        }
      }
      const all = [...map.values()];
      const alive = all.filter((x) => !x._deleted);
      const tombs = all.filter((x) => x._deleted)
        .sort((x, y) => (y.time || 0) - (x.time || 0)).slice(0, 100);
      return [...alive, ...tombs];
    }
    function writeMeta(raw) {
      const ctx = getContext();
      try {
        if (ctx?.chatMetadata && typeof ctx.saveMetadata === "function") {
          ctx.chatMetadata.quickPlatterBookmarks = raw;
          ctx.saveMetadata();
          return true;
        }
      } catch (e) {}
      return false;
    }
    function purgeLocal() {
      try { parentWin().localStorage.removeItem(localKey()); } catch (e) {}
    }
    function loadRaw() {
      let meta = readMetaRaw();
      // 一次性迁移：浏览器旧副本合并进 chatMetadata 后删除
      let local = null;
      try {
        const raw = parentWin().localStorage.getItem(localKey());
        if (raw) { const arr = JSON.parse(raw); if (Array.isArray(arr)) local = arr; }
      } catch (e) {}
      if (local) {
        meta = mergeRaw(meta, local);
        writeMeta(meta);
        purgeLocal();
      }
      return mergeRaw(meta, null);
    }
    function load() {
      return loadRaw().filter((x) => !x._deleted);
    }
    function save(list) {
      const alive = (list || []).filter((x) => x && !x._deleted);
      const aliveIds = new Set(alive.map((x) => String(x.mesid)));
      const tombs = loadRaw().filter((x) => x._deleted && !aliveIds.has(String(x.mesid)));
      const ok = writeMeta(mergeRaw(alive, tombs));
      purgeLocal();
      return ok;
    }
    function removeBookmark(mesid) {
      const rest = load().filter((x) => String(x.mesid) !== String(mesid));
      const tomb = { mesid: String(mesid), _deleted: true, time: Date.now() };
      writeMeta(mergeRaw(rest, [...loadRaw().filter((x) => x._deleted), tomb]));
      purgeLocal();
    }
    // v1.4.1: 收藏/取消后立即同步显示——面板开着就当场刷新列表，
    // 轮盘书签图标由调用方按 toggle 返回值当场更新，不等重开。
    function refreshOpenList() {
      if (openListEl && openListEl.isConnected) {
        try { renderList(openListEl); } catch (e) {}
      }
    }

    function stripText(t) {
      return String(t || "").replace(/<[^>]+>/g, "").replace(/\s+\n/g, "\n").trim();
    }

    // v1.6.9: 显示正则常只对最近几楼生效（maxDepth），旧楼在界面里会
    // 露出思维链/原始代码。收藏与导出时按“它还是最新楼”的深度重渲染
    // 正文洗干净；快照带原文哈希，消息被编辑后自动判定过期。
    function rawHash(t) {
      const str = String(t || "");
      let h = 5381;
      for (let i = 0; i < str.length; i++) h = ((h << 5) + h + str.charCodeAt(i)) >>> 0;
      return `${str.length}:${h.toString(36)}`;
    }
    function depthOf(mesid) {
      const chat = getContext()?.chat || [];
      return chat.slice(Number(mesid) + 1).filter((x) => !x?.is_system).length;
    }
    function renderCleanMesText(msg) {
      const ctx = getContext();
      if (!msg || typeof ctx?.messageFormatting !== "function") return null;
      try {
        // 楼层号传 null，深度为空，正则引擎跳过深度
        // 检查，所有仅显示正则都跑，旧楼也干净。
        return ctx.messageFormatting(msg.mes || "", msg.name || "", !!msg.is_system, !!msg.is_user, null, {}, false);
      } catch (e) { return null; }
    }

    // v1.6.13: 不再靠存 HTML 快照（内联样式后常超
    // 100KB 上限被丢弃，列表/存图只剩一半）。列表与导出时拿原文
    // 现渲染，内存缓存一份，聊天文件里只存楼层号等轻量信息。
    const cleanHtmlCache = new Map();
    function buildShellNode(bm, msg) {
      const w = parentWin();
      const ctx = getContext();
      const doc = w.document;
      const chatEl = doc.querySelector("#chat");
      const width = bm?.width || chatEl?.clientWidth || 375;
      const shell = doc.createElement("div");
      shell.className = "mes";
      shell.setAttribute("mesid", String(bm?.mesid ?? ""));
      shell.style.width = width + "px";
      let avatarSrc = "";
      if (msg?.is_user) avatarSrc = ctx?.userAvatar ? `user_avatars/${ctx.userAvatar}` : "";
      else {
        const av = msg?.avatar || ctx?.characters?.[ctx?.characterId]?.avatar;
        if (av && av !== "default_Seraphina.png") avatarSrc = `characters/${av}`;
      }
      shell.innerHTML =
        `<div class="mesAvatarWrapper"><div class="avatar">${avatarSrc ? `<img src="${avatarSrc}" alt="">` : ""}</div></div>` +
        `<div class="mes_block"><div class="ch_name"><span class="name_text"></span></div><div class="mes_text"></div></div>`;
      shell.querySelector(".name_text").textContent = msg?.name || bm?.name || "";
      return shell;
    }
    function cleanNodeFor(bm, msg) {
      const mesEl = parentWin().document.querySelector(`#chat .mes[mesid="${bm.mesid}"]`);
      return captureMesNode(mesEl || buildShellNode(bm, msg), msg, true);
    }

    function isBookmarked(mesid) {
      return load().some((b) => String(b.mesid) === String(mesid));
    }

    function toggle(cardEl) {
      if (!cardEl) return;
      const mesid = cardEl.getAttribute("mesid");
      if (mesid === null) { toastr.error("找不到楼层号"); return; }
      const list = load();
      const idx = list.findIndex((b) => String(b.mesid) === String(mesid));
      if (idx >= 0) {
        removeBookmark(mesid);
        refreshOpenList();
        toastr.info(`已取消收藏 #${mesid} 楼`);
        return false;
      }
      const ctx = getContext();
      const msg = ctx?.chat?.[Number(mesid)];
      const name = msg?.name || cardEl.querySelector(".name_text")?.textContent?.trim() || "未知";
      const text = stripText(msg?.mes || cardEl.querySelector(".mes_text")?.textContent || "").slice(0, 4000);
      // v1.3.6: 收藏时保存渲染后的消息 HTML（内联计算样式），存图所见即所得；
      // 之后即使那一楼不在当前显示范围，也能按界面原样生成图片。
      // v1.4.0: 重新收藏强制重新抓取渲染 HTML 覆盖旧数据，
      // 并清掉同楼层任何残留条目，不复用旧 html/text
      const depth = depthOf(mesid);
      const html = ""; // v1.6.13 起不存快照，列表/导出时现渲染
      const fresh = list.filter((b) => String(b.mesid) !== String(mesid));
      fresh.unshift({ mesid: String(mesid), name, text, html, width: cardEl.offsetWidth || 0, note: "", time: Date.now(), rawHash: rawHash(msg?.mes), depthAtBookmark: depth });
      list.length = 0; list.push(...fresh);
      save(list);
      refreshOpenList();
      toastr.success(`已收藏 #${mesid} 楼，停留在书签按钮或从区间面板打开列表`);
      return true;
    }

    function jumpTo(bm) {
      const w = parentWin();
      const el = w.document.querySelector(`#chat .mes[mesid="${bm.mesid}"]`);
      if (!el) { toastr.warning(`#${bm.mesid} 楼不在当前显示范围，先加载到那一楼再跳`); return; }
      el.scrollIntoView({ behavior: "smooth", block: "center" });
      const prev = el.style.outline;
      el.style.outline = "2px solid var(--SmartThemeQuoteColor, #e0a458)";
      el.style.outlineOffset = "-2px";
      setTimeout(() => { el.style.outline = prev; }, 1800);
      closeList();
    }

    function themeColor(varName, fallback) {
      try {
        const v = parentWin().getComputedStyle(parentWin().document.documentElement).getPropertyValue(varName).trim();
        return v || fallback;
      } catch (e) { return fallback; }
    }

    // v1.3.6 存图所见即所得：克隆该楼 .mes DOM、内联计算样式后用
    // SVG foreignObject 渲染到 canvas，界面显示什么图片就是什么；
    // 只生成一张长图，超 canvas 上限时等比缩小保单张。
    const INLINE_PROPS = [
      "color", "background-color", "font-family", "font-size", "font-weight",
      "font-style", "line-height", "letter-spacing", "text-align",
      "text-decoration-line", "text-decoration-color", "white-space",
      "word-break", "overflow-wrap", "display", "visibility", "opacity",
      "padding-top", "padding-right", "padding-bottom", "padding-left",
      "margin-top", "margin-right", "margin-bottom", "margin-left",
      "border-top-width", "border-right-width", "border-bottom-width", "border-left-width",
      "border-top-style", "border-right-style", "border-bottom-style", "border-left-style",
      "border-top-color", "border-right-color", "border-bottom-color", "border-left-color",
      "border-radius", "width", "min-width", "max-width", "min-height", "max-height",
      "flex-direction", "flex-wrap", "flex-grow", "flex-shrink", "flex-basis",
      "justify-content", "align-items", "align-self", "order", "gap",
      "position", "top", "right", "bottom", "left", "float", "clear",
      "overflow-x", "overflow-y", "vertical-align", "object-fit", "object-position",
      "aspect-ratio", "list-style-type", "box-sizing", "text-shadow", "filter",
    ];

    const INLINE_DEFAULTS = {
      "opacity": "1", "visibility": "visible", "position": "static",
      "float": "none", "clear": "none", "overflow-x": "visible",
      "overflow-y": "visible", "font-style": "normal", "font-weight": "400",
      "letter-spacing": "normal", "text-decoration-line": "none",
      "white-space": "normal", "word-break": "normal", "overflow-wrap": "normal",
      "flex-direction": "row", "flex-wrap": "nowrap", "flex-grow": "0",
      "flex-shrink": "1", "order": "0", "top": "auto", "right": "auto",
      "bottom": "auto", "left": "auto", "vertical-align": "baseline",
      "object-position": "50% 50%", "aspect-ratio": "auto",
      "text-shadow": "none", "filter": "none", "min-width": "auto",
      "max-width": "none", "min-height": "auto", "max-height": "none",
      "background-color": "rgba(0, 0, 0, 0)",
    };
    function inlineComputedStyles(orig, clone) {
      const w = parentWin();
      const origEls = [orig, ...orig.querySelectorAll("*")];
      const cloneEls = [clone, ...clone.querySelectorAll("*")];
      if (origEls.length !== cloneEls.length) return;
      for (let i = 0; i < origEls.length; i++) {
        try {
          const cs = w.getComputedStyle(origEls[i]);
          let css = "";
          for (const prop of INLINE_PROPS) {
            const v = cs.getPropertyValue(prop);
            if (!v) continue;
            // v1.4.1 存储精简：跳过默认值，书签 HTML 快照体积大幅减小
            if (INLINE_DEFAULTS[prop] === v) continue;
            if (/^(margin|padding)-/.test(prop) && v === "0px") continue;
            if (/^border-(top|right|bottom|left)-width$/.test(prop) && v === "0px") continue;
            css += `${prop}:${v};`;
          }
          if (css) cloneEls[i].setAttribute("style", css);
        } catch (e) {}
      }
    }

    // v1.3.7: 克隆后按原 DOM 逐元素修正，防存图歪/头像过大/诡异空白：
    // - 原界面 display:none / visibility:hidden 的元素（思维链、隐藏按钮、占位）整棵删掉，
    //   否则内联样式不全时会在图里撑出空白段；
    // - img 强制原显示尺寸 px + object-fit，防 natural size 撑爆（头像占满顶部）；
    // - 头像容器固定 px 宽高不收缩；所有元素去掉 transform，防整体偏移/拉伸；
    // - 无文字无图片却占高 >24px 的空占位删掉。
    function pruneAndFixClone(orig, clone) {
      const w = parentWin();
      const origEls = [orig, ...orig.querySelectorAll("*")];
      const cloneEls = [clone, ...clone.querySelectorAll("*")];
      if (origEls.length !== cloneEls.length) return clone;
      const toRemove = [];
      for (let i = 1; i < origEls.length; i++) {
        const o = origEls[i], c = cloneEls[i];
        let cs = null;
        try { cs = w.getComputedStyle(o); } catch (e) {}
        if (cs && (cs.display === "none" || cs.visibility === "hidden" || cs.visibility === "collapse")) {
          toRemove.push(c); continue;
        }
        const r = o.getBoundingClientRect ? o.getBoundingClientRect() : { width: 0, height: 0 };
        const cls = String(o.className || "");
        if (o.tagName === "IMG" && r.width > 0 && r.height > 0) {
          c.style.width = Math.round(r.width) + "px";
          c.style.height = Math.round(r.height) + "px";
          c.style.maxWidth = "none";
          c.style.objectFit = (cs && cs.objectFit && cs.objectFit !== "fill") ? cs.objectFit : "cover";
          c.style.flex = "none";
        } else if (/avatar/i.test(cls) && r.width > 0) {
          c.style.width = Math.round(r.width) + "px";
          if (r.height > 0) c.style.height = Math.round(r.height) + "px";
          c.style.flex = "none";
          c.style.overflow = "hidden";
        } else if (r.height > 24 && !String(o.textContent || "").trim() &&
                   !o.querySelector("img,canvas,svg,video")) {
          toRemove.push(c); continue;
        }
        c.style.transform = "none";
        c.style.translate = "none";
        c.style.rotate = "none";
        c.style.scale = "none";
      }
      toRemove.forEach((el) => { try { el.remove(); } catch (e) {} });
      clone.style.transform = "none";
      return clone;
    }

    // 老版本保存的渲染 HTML 没有尺寸修正：存图/列表展示前兜底修一遍
    function fixStoredHtmlNode(node) {
      if (!node) return node;
      node.querySelectorAll(
        ".mes_reasoning_details,.mes_reasoning,.reasoning,.mes_buttons,.mes_edit_buttons," +
        ".swipe_left,.swipe_right,.mes_swipe_counter,[hidden]"
      ).forEach((el) => el.remove());
      node.querySelectorAll("*").forEach((el) => {
        const st = el.getAttribute("style") || "";
        if (/display\s*:\s*none|visibility\s*:\s*hidden/i.test(st)) { el.remove(); return; }
        el.style.transform = "none";
        el.style.translate = "none";
        el.style.rotate = "none";
        el.style.scale = "none";
      });
      // 头像图没有 px 尺寸时按小图封顶，防 natural size 撑爆
      node.querySelectorAll(".mesAvatarWrapper img, .avatar img, img.avatar").forEach((img) => {
        const wpx = parseFloat(img.style.width) || 0;
        if (!wpx || wpx > 96) {
          img.style.width = "48px"; img.style.height = "48px";
        }
        img.style.maxWidth = "none";
        img.style.objectFit = img.style.objectFit || "cover";
        img.style.flex = "none";
      });
      node.querySelectorAll(".mesAvatarWrapper, .avatar").forEach((el) => {
        const wpx = parseFloat(el.style.width) || 0;
        if (!wpx || wpx > 96) el.style.width = "48px";
        el.style.flex = "none";
        el.style.overflow = "hidden";
      });
      node.style.transform = "none";
      return node;
    }

    // 渲染前等图片真正 load/decode 完成再量高，防量高时图片未撑开、成图溢出变形
    async function waitImages(root) {
      const w = parentWin();
      const imgs = [...root.querySelectorAll("img")];
      await Promise.all(imgs.map((img) => new Promise((res) => {
        const src = img.getAttribute("src") || "";
        if (!src) { res(); return; }
        const probe = new w.Image();
        let done = false;
        const finish = () => { if (!done) { done = true; res(); } };
        probe.onload = finish;
        probe.onerror = finish;
        setTimeout(finish, 3000);
        probe.src = src;
        if (probe.complete && probe.naturalWidth) finish();
      })));
    }

    function sanitizeClone(clone) {
      // 折叠的思维链 details 在 foreignObject 里会把内容全展开，只留标题
      clone.querySelectorAll("details:not([open])").forEach((d) => {
        [...d.children].forEach((ch) => { if (ch.tagName !== "SUMMARY") ch.remove(); });
      });
      clone.querySelectorAll(
        "script,style,iframe,button,input,textarea,select,video,audio," +
        ".mes_buttons,.mes_edit_buttons,.swipe_left,.swipe_right,.mes_swipe_counter," +
        ".mes_reasoning_details,.mes_reasoning,.reasoning,[hidden]"
      ).forEach((el) => el.remove());
      clone.querySelectorAll("*").forEach((el) => {
        for (const attr of [...el.attributes]) {
          if (/^on/i.test(attr.name)) el.removeAttribute(attr.name);
          if ((attr.name === "href" || attr.name === "src") && /^\s*javascript:/i.test(attr.value)) {
            el.removeAttribute(attr.name);
          }
        }
        el.removeAttribute("id");
      });
      clone.removeAttribute("id");
      return clone;
    }

    // 克隆 .mes 并内联样式。useClean 时先把正文换成按最新楼深度
    // 重渲染的干净版本（隐藏思维链等显示正则重新生效），再挂到
    // 离屏容器里量计算样式，保证新正文也带主题样式。
    // HTML 可视化代码块在界面里靠前端助手渲染成画面，messageFormatting
    // 只给出 <pre><code>，直接存图就是一坨代码。把这类代码块按 HTML
    // 本身展开成 div，存图/列表里才是画面样子。
    function materializeHtmlCodeBlocks(root) {
      root.querySelectorAll("pre > code").forEach((code) => {
        const text = code.textContent || "";
        const lang = String(code.className || "");
        if (!/language-(html|xml)/i.test(lang) && !(/^\s*</.test(text) && /style\s*=/.test(text))) return;
        const div = root.ownerDocument.createElement("div");
        if (/<body[\s>]/i.test(text)) {
          // 完整 HTML 文档（前端代码块）：抽 head 样式 + body 内容展开，
          // 直接 innerHTML 会被浏览器丢掉 html/head/body 只剩一半。
          try {
            const doc = new root.ownerDocument.defaultView.DOMParser().parseFromString(text, "text/html");
            const styles = [...doc.querySelectorAll("style")].map((st) => st.outerHTML).join("");
            div.innerHTML = styles + (doc.body ? doc.body.innerHTML : text);
          } catch (e) { div.innerHTML = text; }
        } else {
          div.innerHTML = text;
        }
        code.parentElement.replaceWith(div);
      });
    }

    function captureMesNode(cardEl, msg, useClean) {
      const w = parentWin();
      let source = cardEl, holder = null;
      const cw = cardEl.offsetWidth || 375;
      try {
        const probe = cardEl.cloneNode(true);
        if (useClean && msg) {
          const clean = renderCleanMesText(msg);
          const mesText = probe.querySelector(".mes_text");
          if (clean != null && mesText) mesText.innerHTML = clean;
        }
        materializeHtmlCodeBlocks(probe);
        // 必须挂进 #chat 里量样式：主题 CSS 多是 #chat .mes 作用域，
        // 挂 body 上算出的样式是错的（折叠思维链会展开、高度减半）。
        holder = w.document.createElement("div");
        holder.style.cssText = `position:fixed;left:-99999px;top:0;width:${cw}px;opacity:0;pointer-events:none;`;
        probe.style.width = cw + "px";
        holder.appendChild(probe);
        (w.document.querySelector("#chat") || w.document.body).appendChild(holder);
        source = probe;
        const clone = source.cloneNode(true);
        inlineComputedStyles(source, clone);
        pruneAndFixClone(source, clone);
        sanitizeClone(clone);
        clone.style.margin = "0";
        clone.style.width = cw + "px";
        clone.style.maxWidth = cw + "px";
        clone.style.boxSizing = "border-box";
        clone.style.overflow = "hidden";
        return clone;
      } finally {
        if (holder) holder.remove();
      }
    }

    // 收藏时抓取渲染 HTML：克隆 .mes、内联样式、去操作按钮，超长不存防撑爆元数据

    function downloadBlob(w, blob, fname) {
      const a = w.document.createElement("a");
      a.href = w.URL.createObjectURL(blob);
      a.download = fname;
      w.document.body.appendChild(a); a.click(); a.remove();
      setTimeout(() => { try { w.URL.revokeObjectURL(a.href); } catch (e) {} }, 4000);
    }

    // 把克隆里的图片转 dataURL 内嵌；跨域/失败的图片降级移除并计数
    async function embedImages(root) {
      const w = parentWin();
      let dropped = 0;
      for (const img of root.querySelectorAll("img")) {
        const src = img.getAttribute("src") || "";
        if (!src || src.startsWith("data:")) continue;
        try {
          const abs = new w.URL(src, w.location.href).href;
          const ctrl = typeof w.AbortController === "function" ? new w.AbortController() : null;
          const timer = ctrl ? setTimeout(() => ctrl.abort(), 4000) : null;
          const resp = await w.fetch(abs, ctrl ? { signal: ctrl.signal } : undefined);
          if (timer) clearTimeout(timer);
          if (!resp.ok) throw new Error("http " + resp.status);
          const blob = await resp.blob();
          const dataUrl = await new Promise((res, rej) => {
            const fr = new w.FileReader();
            fr.onload = () => res(fr.result);
            fr.onerror = rej;
            fr.readAsDataURL(blob);
          });
          img.setAttribute("src", dataUrl);
        } catch (e) {
          dropped++;
          const ph = root.ownerDocument.createElement("span");
          ph.textContent = img.getAttribute("alt") ? `[图片：${img.getAttribute("alt")}]` : "[图片]";
          ph.setAttribute("style", "opacity:.6;font-size:.85em;");
          img.replaceWith(ph);
        }
      }
      return dropped;
    }

    // foreignObject 渲染单张长图；超 canvas 上限等比缩小，始终一张
    async function renderNodeToPng(node, width) {
      const w = parentWin();
      const doc = w.document;
      await waitImages(node);
      return new Promise((resolve, reject) => {
        const holder = doc.createElement("div");
        holder.style.cssText = `position:fixed;left:-99999px;top:0;width:${width}px;overflow:hidden;visibility:hidden;pointer-events:none;`;
        node.style.width = width + "px";
        node.style.maxWidth = width + "px";
        node.style.boxSizing = "border-box";
        node.style.overflow = "hidden";
        node.style.margin = "0";
        holder.appendChild(node);
        doc.body.appendChild(holder);
        const rectH = node.getBoundingClientRect ? node.getBoundingClientRect().height : 0;
        let height = Math.ceil(Math.max(node.scrollHeight || 0, node.offsetHeight || 0, rectH || 0));
        if (!height) { holder.remove(); reject(new Error("无法测量消息高度")); return; }
        const chatBg = (() => {
          try {
            const c = w.getComputedStyle(doc.querySelector("#chat") || doc.body).backgroundColor;
            if (c && c !== "transparent" && c !== "rgba(0, 0, 0, 0)") return c;
          } catch (e) {}
          return themeColor("--SmartThemeBlurTintColor", "#26222b");
        })();
        const wrapper = doc.createElement("div");
        wrapper.setAttribute("xmlns", "http://www.w3.org/1999/xhtml");
        wrapper.style.cssText = `width:${width}px;height:${height}px;overflow:hidden;background:${chatBg};margin:0;padding:0;box-sizing:border-box;`;
        wrapper.appendChild(node);
        holder.remove();
        const xhtml = new w.XMLSerializer().serializeToString(wrapper);
        const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">` +
          `<foreignObject x="0" y="0" width="${width}" height="${height}">${xhtml}</foreignObject></svg>`;
        const img = new w.Image();
        img.onload = () => {
          try {
            const MAX_DIM = 16000, MAX_AREA = 64000000;
            let scale = Math.min(2, MAX_DIM / width, MAX_DIM / height,
              Math.sqrt(MAX_AREA / (width * height)));
            if (!(scale > 0)) scale = 1;
            const canvas = doc.createElement("canvas");
            canvas.width = Math.max(1, Math.round(width * scale));
            canvas.height = Math.max(1, Math.round(height * scale));
            const c = canvas.getContext("2d");
            c.fillStyle = chatBg; c.fillRect(0, 0, canvas.width, canvas.height);
            // 同比例绘制：canvas 宽高 = 原宽高 × 同一 scale，不拉伸
            c.drawImage(img, 0, 0, width * scale, height * scale);
            canvas.toBlob((blob) => {
              if (blob) resolve(blob);
              else reject(new Error("canvas 导出失败（可能图片跨域污染）"));
            }, "image/png");
          } catch (e) { reject(e); }
        };
        img.onerror = () => reject(new Error("SVG 渲染失败"));
        img.src = "data:image/svg+xml;charset=utf-8," + encodeURIComponent(svg);
      });
    }

    // 纯文本兜底（老书签无 HTML 且当前找不到该楼）：单张长图，超限等比缩小
    function saveTextImage(bm, fname) {
      const w = parentWin();
      const W = 900, PAD = 56;
      const bg = themeColor("--SmartThemeBlurTintColor", "#26222b");
      const fg = themeColor("--SmartThemeBodyColor", "#f2ede6");
      const accent = themeColor("--SmartThemeQuoteColor", "#e0a458");
      const font = '"PingFang SC","Microsoft YaHei",sans-serif';
      const meas = w.document.createElement("canvas").getContext("2d");
      meas.font = `34px ${font}`;
      const lines = [];
      for (const para of String(bm.text || "").split("\n")) {
        if (!para) { lines.push(""); continue; }
        let cur = "";
        for (const ch of para) {
          if (meas.measureText(cur + ch).width > W - PAD * 2 && cur) { lines.push(cur); cur = ch; }
          else cur += ch;
        }
        if (cur) lines.push(cur);
      }
      const lineH = 52, headH = 190, footH = 90;
      const H = headH + lines.length * lineH + footH;
      const scale = Math.min(1, 16000 / H, Math.sqrt(64000000 / (W * H)));
      const canvas = w.document.createElement("canvas");
      canvas.width = Math.round(W * scale); canvas.height = Math.round(H * scale);
      const c = canvas.getContext("2d");
      c.scale(scale, scale);
      c.fillStyle = bg; c.fillRect(0, 0, W, H);
      c.fillStyle = accent; c.fillRect(0, 0, W, 8);
      c.fillStyle = fg;
      c.font = `bold 40px ${font}`;
      c.fillText(`${bm.name} · #${bm.mesid} 楼`, PAD, 84);
      c.font = `26px ${font}`; c.globalAlpha = 0.75;
      c.fillText(new Date(bm.time).toLocaleString() + (bm.note ? ` · ${bm.note}` : ""), PAD, 132);
      c.globalAlpha = 1;
      c.font = `34px ${font}`;
      lines.forEach((ln, i) => c.fillText(ln, PAD, headH + i * lineH));
      c.font = `24px ${font}`; c.globalAlpha = 0.6;
      c.fillText("— 快捷拼盘 · 收藏书签", PAD, H - 36);
      canvas.toBlob((blob) => {
        if (blob) { downloadBlob(w, blob, fname); toastr.success("已保存图片（纯文本排版）"); }
        else toastr.error("存图失败：canvas 导出为空");
      }, "image/png");
    }

    // v1.6.15: 存图走 snapdom（同目录独立文件，点击存图才懒加载，
    // 不拖启动；embedFonts 内联酒馆字体，iframe 实况串行抓取）。
    // 本地懒加载，不拖启动、不依赖网络。
    let snapdomPromise = null;
    function loadSnapdom() {
      if (!snapdomPromise) {
        const w = parentWin();
        const script = [...w.document.querySelectorAll("script[src]")]
          .find((el) => /quick-platter\/index\.js/.test(el.getAttribute("src") || ""));
        const base = script ? script.src.replace(/index\.js.*$/, "") : "scripts/extensions/third-party/quick-platter/";
        snapdomPromise = import(base + "snapdom.js").then((m) => m.snapdom);
      }
      return snapdomPromise;
    }
    async function saveImageSnap(bm, msg) {
      const w = parentWin();
      const doc = w.document;
      const snapdom = await loadSnapdom();
      const liveMes = doc.querySelector(`#chat .mes[mesid="${bm.mesid}"]`);
      const clone = liveMes ? liveMes.cloneNode(true) : buildShellNode(bm, msg);
      clone.querySelectorAll(".mes_buttons,.mes_edit_buttons,.for_checkbox,.del_checkbox,.swipe_left,.swipeRightBlock,.swipes-counter,.mes_ghost,.mes_reasoning_details,.mes_reasoning").forEach((el) => el.remove());
      const mesText = clone.querySelector(".mes_text");
      const clean = renderCleanMesText(msg);
      if (clean != null && mesText) mesText.innerHTML = clean;
      // iframe 实况串行抓取替换前端代码块（该楼在界面里才有）
      if (liveMes && mesText) {
        const frames = [...liveMes.querySelectorAll("iframe")]
          .filter((f) => new RegExp(`^TH-message--${bm.mesid}--\\d+`).test(f.id))
          .sort((a, b) => a.id.localeCompare(b.id, undefined, { numeric: true }));
        const pres = [...mesText.querySelectorAll("pre")].filter((pre) =>
          /html>|<head>|<body/.test(pre.textContent || ""));
        for (let i = 0; i < pres.length; i++) {
          const root = frames[i]?.contentDocument?.body;
          if (!root) continue;
          try {
            const img = await snapdom.toPng(root, { embedFonts: true, backgroundColor: null, compress: true });
            img.style.cssText = `width:${frames[i].clientWidth || "100%"}${frames[i].clientWidth ? "px" : ""};height:auto;display:block;`;
            pres[i].replaceWith(img);
          } catch (e) {}
        }
      }
      if (mesText) materializeHtmlCodeBlocks(clone);
      clone.querySelectorAll("details:not([open])").forEach((d) => {
        const summary = d.querySelector(":scope > summary");
        [...d.childNodes].forEach((n) => { if (n !== summary) n.remove(); });
      });
      const realChat = doc.getElementById("chat");
      const host = doc.createElement("div");
      host.id = "chat";
      if (realChat?.className) host.className = realChat.className;
      host.style.cssText = `position:fixed;left:-100000px;top:0;width:${realChat?.clientWidth || bm.width || 375}px;pointer-events:none;`;
      const freeze = doc.createElement("style");
      freeze.textContent = "#chat *{animation-duration:0s !important;animation-delay:0s !important;animation-iteration-count:1 !important;animation-fill-mode:forwards !important;transition:none !important;}";
      host.appendChild(freeze);
      host.appendChild(clone);
      doc.body.appendChild(host);
      try {
        clone.getBoundingClientRect();
        await Promise.race([
          Promise.all([...clone.querySelectorAll("img")].map((im) => im.decode?.().catch(() => {}))),
          new Promise((r) => setTimeout(r, 3000)),
        ]);
        try { await Promise.race([doc.fonts?.ready, new Promise((r) => setTimeout(r, 3000))]); } catch (e) {}
        const bg = (() => {
          const c = w.getComputedStyle(realChat || doc.body).backgroundColor;
          return c && c !== "transparent" && c !== "rgba(0, 0, 0, 0)" ? c : themeColor("--SmartThemeBlurTintColor", "#26222b");
        })();
        const blob = await snapdom.toBlob(clone, {
          embedFonts: true, backgroundColor: bg,
          scale: Math.min(w.devicePixelRatio || 1, 1.5), type: "jpeg", quality: 0.9,
        });
        if (!blob) throw new Error("snapdom 导出为空");
        downloadBlob(w, blob, `书签-${bm.name}-${bm.mesid}楼.jpg`);
        toastr.success("已保存图片");
      } finally { host.remove(); }
    }

    async function saveImage(bm) {
      const w = parentWin();
      const fname = `书签-${bm.name}-${bm.mesid}楼.png`;
      const msg = getContext()?.chat?.[Number(bm.mesid)];
      if (msg) {
        try { await saveImageSnap(bm, msg); return; }
        catch (e) { console.warn("[Quick-Platter] snapdom 存图失败，回退旧渲染:", e); }
      }
      try {
        let node = null, width = bm.width || 375;
        const mesEl = w.document.querySelector(`#chat .mes[mesid="${bm.mesid}"]`);
        if (msg) {
          node = cleanNodeFor(bm, msg);
          width = mesEl?.offsetWidth || width;
        } else if (bm.html) {
          const tpl = w.document.createElement("template");
          tpl.innerHTML = bm.html.trim();
          const shell = tpl.content.firstElementChild;
          node = captureMesNode(shell, msg, !!msg);
          fixStoredHtmlNode(node);
        }
        if (!node) {
          const clean = msg ? renderCleanMesText(msg) : null;
          saveTextImage(clean != null ? { ...bm, text: stripText(clean) } : bm, fname);
          return;
        }
        const dropped = await embedImages(node);
        try {
          const blob = await renderNodeToPng(node, width);
          downloadBlob(w, blob, fname);
          toastr.success(dropped ? `已保存图片（${dropped} 张图片跨域已降级）` : "已保存图片");
        } catch (e) {
          node.querySelectorAll("img").forEach((im) => im.remove());
          try {
            const blob = await renderNodeToPng(node, width);
            downloadBlob(w, blob, fname);
            toastr.success("已保存图片（图片跨域已降级）");
          } catch (e2) {
            console.warn("[Quick-Platter] 存图渲染失败，退纯文本:", e2);
            const clean = msg ? renderCleanMesText(msg) : null;
            saveTextImage(clean != null ? { ...bm, text: stripText(clean) } : bm, fname);
          }
        }
      } catch (e) {
        console.warn("[Quick-Platter] 存图失败，退纯文本:", e);
        saveTextImage(bm, fname);
      }
    }

    // v1.3.3: 面板改原生 DOM + 全 inline 样式。
    // 旧版用 jQuery HTML 字符串 + 内嵌 <style>：style 若被 jQuery/ST 清理，
    // overlay 就只是 body 末尾的普通 div，在 ST 固定高度布局里落在可视区外，
    // 表现为「无报错、无面板」。inline 样式不依赖任何样式表，一定生效。
    let cleanupListListeners = null;
    function closeList() {
      // v1.3.5: overlay 与 panel 是 documentElement 下的两个独立节点，一起移除
      for (const id of [OVERLAY_ID, PANEL_ID]) {
        try { parentWin().document.getElementById(id)?.remove(); } catch (e) {}
        try { document.getElementById(id)?.remove(); } catch (e) {}
      }
      try { cleanupListListeners?.(); } catch (e) {}
      cleanupListListeners = null;
      repositionPanel = null;
      openListEl = null;
    }

    function mkEl(doc, tag, style, text) {
      const el = doc.createElement(tag);
      if (style) el.style.cssText = style;
      if (text != null) el.textContent = text;
      return el;
    }

    const BM_BORDER = "1px solid color-mix(in srgb, var(--SmartThemeBodyColor) 15%, transparent)";

    // v1.3.7: 列表条目展示酒馆实际渲染效果（收藏时保存的渲染 HTML：
    // 头像小图+名字+渲染正文，主题样式）；老书签无 HTML 时先尝试从
    // 当前聊天补抓，补不到退纯文本。
    // v1.3.9: 每条消息在条目内单独滑动看全文（正文区限高 260px +
    // overflow-y:auto + overscroll-behavior:contain，滑到底不带动列表），
    // 点条目/「放大查看」把条目区放大到 55vh 仍内滚；整个列表照常可滑。
    // v1.4.0: 旧格式 HTML 特征（显示代码而非渲染内容）：含代码围栏、
    // 转义的原始标签、前端代码块占位按钮等。命中且该楼当前可见时
    // 自动重新抓取刷新，不再让旧样子一直留着。
    function backfillHtml(b) {
      const msg = getContext()?.chat?.[Number(b.mesid)];
      if (!msg) return b.html || "";
      const key = `${b.mesid}:${rawHash(msg.mes)}`;
      if (cleanHtmlCache.has(key)) return cleanHtmlCache.get(key);
      try {
        const html = cleanNodeFor(b, msg).outerHTML;
        if (cleanHtmlCache.size > 20) cleanHtmlCache.clear();
        cleanHtmlCache.set(key, html);
        return html;
      } catch (e) { return b.html || ""; }
    }

    function buildRenderedPreview(doc, b) {
      const html = backfillHtml(b);
      if (!html) return null;
      try {
        const tpl = doc.createElement("template");
        tpl.innerHTML = html.trim();
        const node = tpl.content.firstElementChild;
        if (!node) return null;
        fixStoredHtmlNode(node);
        // 适配面板宽度：去掉非头像元素的固定 px 宽，头像保持小图
        node.querySelectorAll("*").forEach((el) => {
          const cls = String(el.className || "");
          if (el.tagName === "IMG" || /avatar/i.test(cls)) return;
          el.style.removeProperty("width");
          el.style.removeProperty("min-width");
          el.style.removeProperty("max-width");
          el.style.removeProperty("flex-basis");
        });
        node.querySelectorAll(".mesAvatarWrapper img, .avatar img, img.avatar").forEach((img) => {
          img.style.width = "40px"; img.style.height = "40px";
          img.style.objectFit = "cover"; img.style.flex = "none";
        });
        node.querySelectorAll(".mesAvatarWrapper, .avatar").forEach((el) => {
          el.style.width = "40px"; el.style.height = "40px";
          el.style.flex = "none"; el.style.overflow = "hidden";
        });
        node.style.width = "100%";
        node.style.maxWidth = "100%";
        node.style.margin = "0";
        node.style.boxSizing = "border-box";
        node.style.overflow = "hidden";
        node.style.pointerEvents = "none";

        // v1.3.9: 正文区是条目自己的滚动窗，不再限高渐隐截断
        const wrap = mkEl(doc, "div",
          "position:relative;margin-top:6px;max-height:260px;overflow-y:auto;overflow-x:hidden;" +
          "-webkit-overflow-scrolling:touch;overscroll-behavior:contain;touch-action:pan-y;" +
          "border-radius:8px;scrollbar-width:thin;padding-right:4px;box-sizing:border-box;");
        wrap.className = "qp-bm-preview qp-bm-itemscroll";
        wrap.appendChild(node);

        const holder = mkEl(doc, "div", "");
        holder.appendChild(wrap);
        const longText = String(b.text || "").length > 260;
        const expandBtn = mkEl(doc, "button",
          `width:100%;margin-top:6px;padding:6px;border-radius:8px;border:${BM_BORDER};background:transparent;color:inherit;font-size:13px;`,
          "放大查看");
        expandBtn.type = "button";
        expandBtn.className = "qp-bm-expand";
        expandBtn.style.display = longText ? "" : "none";
        let expanded = false;
        const toggleExpand = () => {
          expanded = !expanded;
          // 放大只是把条目滚动窗变高（55vh），仍在窗内滑动看全文，
          // 不把整条消息撑进列表，避免列表被一条长消息占满。
          wrap.style.maxHeight = expanded ? "55vh" : "260px";
          expandBtn.textContent = expanded ? "收起" : "放大查看";
          return expanded;
        };
        holder._qpToggleExpand = toggleExpand;
        expandBtn.addEventListener("click", (e) => { e.stopPropagation(); toggleExpand(); });
        holder.appendChild(expandBtn);
        // 渲染后实测高度：内容没超滚动窗就不显示放大按钮、窗高随内容
        const raf = parentWin().requestAnimationFrame || ((fn) => setTimeout(fn, 16));
        raf(() => {
          try {
            if (!expanded && node.scrollHeight <= 264) {
              expandBtn.style.display = "none";
              wrap.style.maxHeight = "none";
            } else if (!expanded) {
              expandBtn.style.display = "";
            }
          } catch (e) {}
        });
        return holder;
      } catch (e) { return null; }
    }

    function renderList(listEl) {
      const doc = listEl.ownerDocument;
      listEl.textContent = "";
      let all = [];
      try {
        all = load().filter(Boolean).sort((a, b) => (b.time || 0) - (a.time || 0));
      } catch (e) {
        listEl.appendChild(mkEl(doc, "div", "text-align:center;opacity:.8;padding:32px 0;", "书签读取失败：" + (e?.message || e)));
        return;
      }
      const kw = keyword.trim().toLowerCase();
      const filtered = kw ? all.filter((b) => (`${b.name || ""} ${b.text || ""} ${b.note || ""} ${b.mesid || ""}`).toLowerCase().includes(kw)) : all;
      const shown = filtered.slice(0, page * PAGE_SIZE);
      if (!filtered.length) {
        listEl.appendChild(mkEl(doc, "div", "text-align:center;opacity:.7;padding:32px 0;",
          all.length ? "没有匹配的书签" : "还没有收藏，长按消息滑到书签按钮即可收藏"));
        try { repositionPanel?.(); } catch (e) {}
        return;
      }
      for (const b of shown) {
        const item = mkEl(doc, "div", `padding:12px;border:${BM_BORDER};border-radius:12px;margin-bottom:10px;cursor:pointer;`);
        item.dataset.mesid = String(b.mesid ?? "");
        const head = mkEl(doc, "div", "display:flex;justify-content:space-between;gap:8px;font-size:13px;opacity:.9;");
        head.appendChild(mkEl(doc, "b", "", String(b.name || "未知")));
        head.appendChild(mkEl(doc, "span", "", `#${b.mesid} 楼 · ${new Date(b.time || Date.now()).toLocaleString()}`));
        item.appendChild(head);
        if (b.note) item.appendChild(mkEl(doc, "div", "font-size:13px;margin-top:4px;color:var(--SmartThemeQuoteColor,#e0a458);", "📝 " + b.note));
        const preview = buildRenderedPreview(doc, b);
        let toggleFull = null;
        if (preview) {
          item.appendChild(preview);
          toggleFull = preview._qpToggleExpand || null;
        } else {
          // v1.3.9: 纯文本老书签也全文放进条目滚动窗内单独滑动，
          // 点条目在 260px / 55vh 窗高之间切换，不再截断摘要。
          const bodyText = String(b.text || "");
          const textEl = mkEl(doc, "div",
            "margin-top:6px;font-size:14px;line-height:1.55;white-space:pre-wrap;word-break:break-word;" +
            "max-height:260px;overflow-y:auto;overflow-x:hidden;-webkit-overflow-scrolling:touch;" +
            "overscroll-behavior:contain;touch-action:pan-y;scrollbar-width:thin;padding-right:4px;box-sizing:border-box;",
            bodyText);
          textEl.className = "qp-bm-itemscroll";
          item.appendChild(textEl);
          let expanded = false;
          toggleFull = () => {
            expanded = !expanded;
            textEl.style.maxHeight = expanded ? "55vh" : "260px";
            return expanded;
          };
        }
        const actions = mkEl(doc, "div", "display:flex;gap:8px;margin-top:10px;");
        for (const [act, label] of [["jump", "跳转"], ["img", "存图"], ["note", "备注"], ["del", "删除"]]) {
          const btn = mkEl(doc, "button", `flex:1;padding:8px;border-radius:9px;border:${BM_BORDER};background:transparent;color:inherit;`, label);
          btn.type = "button";
          btn.dataset.act = act;
          btn.addEventListener("click", (e) => {
            e.stopPropagation();
            const list = load();
            const bm = list.find((x) => String(x.mesid) === String(b.mesid));
            if (!bm) return;
            if (act === "jump") jumpTo(bm);
            else if (act === "img") saveImage(bm);
            else if (act === "note") {
              const note = parentWin().prompt("备注", bm.note || "");
              if (note !== null) { bm.note = note.trim(); save(list); renderList(listEl); }
            } else if (act === "del") {
              removeBookmark(b.mesid);
              renderList(listEl);
            }
          });
          actions.appendChild(btn);
        }
        item.appendChild(actions);
        // v1.3.8: 点击条目展开/收起完整消息，跳转只走「跳转」按钮
        // v1.3.9: 条目内/列表滑动后松手的 click 不误触放大（位移>8px 忽略）
        let downX = null, downY = null;
        item.addEventListener("pointerdown", (e) => { downX = e.clientX; downY = e.clientY; });
        item.addEventListener("click", (e) => {
          if (downX !== null && Math.hypot(e.clientX - downX, e.clientY - downY) > 8) return;
          try { toggleFull?.(); } catch (e2) {}
        });
        listEl.appendChild(item);
      }
      if (filtered.length > shown.length) {
        const more = mkEl(doc, "button", `width:100%;padding:8px;border-radius:9px;border:${BM_BORDER};background:transparent;color:inherit;`,
          `加载更多（${shown.length}/${filtered.length}）`);
        more.type = "button";
        more.addEventListener("click", () => { page++; renderList(listEl); });
        listEl.appendChild(more);
      }
      try { repositionPanel?.(); } catch (e) {}
      try { listEl._qpUpdateScrollbar?.(); } catch (e) {}
    }

    function openList() {
      try {
        const w = parentWin();
        const p$ = parent$();
        const pDoc = w.document;
        const openedAt = Date.now();
        closeList(); page = 1; keyword = "";

        // v1.3.5: 沿用真机正常的预设面板/区间面板显示方案：
        // jQuery 建 overlay append 到 body，overlay fixed 全屏 flex 居中，
        // 内容是 overlay 内的静态子元素靠 flex 居中（不是 fixed 贴底），
        // 底色 color-mix(BlurTint 92%) + backdrop-filter blur(16px)。
        // 此前书签 panel 用 fixed bottom/像素定位落在可视区外；像素硬钉
        // 只保留为 rect 异常时的兜底。
        let $overlay = p$(`#${OVERLAY_ID}`, pDoc);
        if (!$overlay.length) {
          $overlay = p$(`<div id="${OVERLAY_ID}"></div>`);
          pDoc.body.appendChild($overlay[0]);
        }
        $overlay.html(`
          <div id="${PANEL_ID}" style="
            background: color-mix(in srgb, var(--SmartThemeBlurTintColor, #202025) 92%, transparent);
            backdrop-filter: blur(16px);
            -webkit-backdrop-filter: blur(16px);
            border: 1px solid color-mix(in srgb, var(--SmartThemeBodyColor) 15%, transparent);
            border-radius: 12px;
            width: 560px;
            max-width: 92vw;
            max-height: 80vh;
            display: flex;
            flex-direction: column;
            color: var(--SmartThemeBodyColor, #f2ede6);
            font-size: 14px;
            box-sizing: border-box;
          ">
            <div style="display:flex;gap:8px;padding:14px;flex-shrink:0;box-sizing:border-box;">
              <input type="text" class="qp-bm-search" placeholder="搜索书签（角色/内容/备注/楼层）" style="
                flex:1;min-width:0;padding:9px 12px;border-radius:10px;box-sizing:border-box;
                border:1px solid color-mix(in srgb, var(--SmartThemeBodyColor) 15%, transparent);
                background:transparent;color:inherit;">
              <button type="button" class="qp-bm-close" style="
                padding:9px 14px;border-radius:10px;
                border:1px solid color-mix(in srgb, var(--SmartThemeBodyColor) 15%, transparent);
                background:transparent;color:inherit;">关闭</button>
            </div>
            <div class="qp-bm-listwrap" style="position:relative;flex:1 1 auto;min-height:0;display:flex;box-sizing:border-box;">
              <div class="qp-bm-list" style="flex:1 1 auto;min-height:0;overflow-y:auto;overflow-x:hidden;-webkit-overflow-scrolling:touch;overscroll-behavior:contain;padding:0 22px 14px 14px;box-sizing:border-box;scrollbar-width:none;"></div>
              <div class="qp-bm-scrolltrack" style="position:absolute;top:2px;right:4px;bottom:8px;width:8px;border-radius:4px;background:rgba(127,127,127,.18);z-index:2;">
                <div class="qp-bm-scrollthumb" style="position:absolute;left:0;top:0;width:8px;min-height:36px;border-radius:4px;background:color-mix(in srgb, var(--SmartThemeQuoteColor, var(--SmartThemeHyperLinkColor, #4a69bd)) 55%, transparent);opacity:.85;cursor:pointer;touch-action:none;"></div>
              </div>
            </div>
            <div style="flex-shrink:0;padding:8px 14px 12px;font-size:11px;opacity:.55;text-align:center;box-sizing:border-box;">书签只随聊天文件保存（换浏览器/设备打开同一聊天可同步查看）</div>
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

        const overlay = $overlay[0];
        const panel = pDoc.getElementById(PANEL_ID);
        const listEl = $overlay.find(".qp-bm-list")[0];
        const search = $overlay.find(".qp-bm-search")[0];
        openListEl = listEl;

        $overlay.off("click.qpbm").on("click.qpbm", function (e) {
          // 打开后 400ms 内忽略背景 click：停留触发后松手的合成 click
          if (e.target === this && Date.now() - openedAt > 400) closeList();
        });
        // v1.3.6: 面板内触摸不冒泡，避免轮盘/长按/编辑守卫拦截列表滚动；
        // 背景触摸滑动不带动下层聊天滚动。
        for (const ev of ["touchstart", "touchmove", "touchend", "touchcancel"]) {
          panel.addEventListener(ev, (e) => e.stopPropagation(), { passive: true });
        }
        overlay.addEventListener("touchmove", (e) => {
          if (e.target === overlay) e.preventDefault();
        }, { passive: false });
        // v1.3.8: 滚动沿用真机正常的预设面板（.pt-quick-menu-content:
        // overflow-y:auto;flex:1 1 auto;min-height:0，面板只 max-height:80vh），
        // 撤掉 v1.3.7 手动 touch 滚动——其 preventDefault 会锁死原生滚动。
        // 右侧可见滑动条只保留自绘 track/thumb（可拖、点 track 跳转）；
        // v1.3.9: v1.3.8 同时注入 webkit 原生滚动条样式，真机展开时右边
        // 出现两个滑动条。现隐藏列表原生滚动条（scrollbar-width:none +
        // ::-webkit-scrollbar{display:none}），只剩自绘一个；条目内滚动区
        // 用 4px 细滚动条与列表区分。样式元素已存在时也更新内容，
        // 避免旧版注入的样式残留。
        (() => {
          let st = pDoc.getElementById("qp-bm-scrollbar-style");
          if (!st) {
            st = pDoc.createElement("style");
            st.id = "qp-bm-scrollbar-style";
            pDoc.head.appendChild(st);
          }
          st.textContent =
            ".qp-bm-list{scrollbar-width:none}" +
            ".qp-bm-list::-webkit-scrollbar{display:none;width:0;height:0}" +
            ".qp-bm-itemscroll{scrollbar-width:thin}" +
            ".qp-bm-itemscroll::-webkit-scrollbar{width:4px}" +
            ".qp-bm-itemscroll::-webkit-scrollbar-track{background:transparent}" +
            ".qp-bm-itemscroll::-webkit-scrollbar-thumb{background:rgba(160,160,160,.55);border-radius:2px}";
          const track = $overlay.find(".qp-bm-scrolltrack")[0];
          const thumb = $overlay.find(".qp-bm-scrollthumb")[0];
          const update = () => {
            const raf = w.requestAnimationFrame || ((fn) => setTimeout(fn, 16));
            raf(() => {
              try {
                const sh = listEl.scrollHeight, ch = listEl.clientHeight;
                const trackH = track.clientHeight || Math.max(0, ch - 10);
                if (!trackH || sh <= ch + 1) { track.style.display = "none"; return; }
                track.style.display = "";
                const thumbH = Math.max(36, Math.round(trackH * ch / sh));
                const maxTop = trackH - thumbH;
                thumb.style.height = thumbH + "px";
                thumb.style.top = Math.round(maxTop * listEl.scrollTop / (sh - ch)) + "px";
              } catch (e) {}
            });
          };
          listEl._qpUpdateScrollbar = update;
          listEl.addEventListener("scroll", update, { passive: true });
          // 拖动 thumb / 点 track 跳转
          let dragY = null, dragScroll = 0;
          const scrollToTrackY = (clientY) => {
            const r = track.getBoundingClientRect();
            const ratio = Math.max(0, Math.min(1, (clientY - r.top) / Math.max(1, r.height)));
            listEl.scrollTop = ratio * (listEl.scrollHeight - listEl.clientHeight);
          };
          thumb.addEventListener("pointerdown", (e) => {
            dragY = e.clientY; dragScroll = listEl.scrollTop;
            try { thumb.setPointerCapture(e.pointerId); } catch (_) {}
            e.preventDefault(); e.stopPropagation();
          });
          thumb.addEventListener("pointermove", (e) => {
            if (dragY === null) return;
            const trackH = track.clientHeight || 1;
            const scale = (listEl.scrollHeight - listEl.clientHeight) / Math.max(1, trackH - thumb.offsetHeight);
            listEl.scrollTop = dragScroll + (e.clientY - dragY) * scale;
            e.preventDefault();
          });
          const endDrag = () => { dragY = null; };
          thumb.addEventListener("pointerup", endDrag);
          thumb.addEventListener("pointercancel", endDrag);
          track.addEventListener("pointerdown", (e) => {
            if (e.target === thumb) return;
            scrollToTrackY(e.clientY); e.preventDefault(); e.stopPropagation();
          });
          update();
        })();
        $overlay.find(".qp-bm-close").off("click").on("click", closeList);
        search.addEventListener("input", () => { keyword = search.value; page = 1; renderList(listEl); });

        try { renderList(listEl); }
        catch (e) {
          listEl.textContent = "";
          listEl.appendChild(mkEl(pDoc, "div", "text-align:center;opacity:.8;padding:32px 0;",
            "书签列表渲染失败：" + (e?.message || e)));
        }

        // 兜底：rAF 复核 panel rect 在视口内；异常才启用像素硬钉
        // （panel 移到 documentElement 独立节点，显式像素 top/left/width，
        // 按 rect 偏差反向修正，不透明底色，z-index 100000）。
        let pinned = false;
        const pixelPin = () => {
          if (!panel.isConnected) return;
          const vv = w.visualViewport;
          const iw = w.innerWidth || pDoc.documentElement.clientWidth || 375;
          const ih = w.innerHeight || pDoc.documentElement.clientHeight || 600;
          const viewLeft = vv ? vv.offsetLeft : 0;
          const viewBottom = vv ? vv.offsetTop + vv.height : ih;
          if (!pinned) {
            pinned = true;
            pDoc.documentElement.appendChild(panel);
            panel.style.position = "fixed";
            panel.style.zIndex = "100000";
            panel.style.margin = "0";
            panel.style.background = "#26222b";
          }
          panel.style.width = iw + "px";
          panel.style.maxWidth = iw + "px";
          panel.style.maxHeight = Math.round(ih * 0.82) + "px";
          const ph = panel.offsetHeight || panel.getBoundingClientRect().height || 180;
          let leftPx = viewLeft;
          let topPx = viewBottom - ph;
          panel.style.left = leftPx + "px";
          panel.style.top = topPx + "px";
          for (let i = 0; i < 3; i++) {
            const r = panel.getBoundingClientRect();
            if (!(r.width > 0 && r.height > 0)) break;
            const dx = r.left - viewLeft;
            const dy = r.bottom - viewBottom;
            if (Math.abs(dx) <= 1 && Math.abs(dy) <= 1) break;
            leftPx -= dx;
            topPx -= dy;
            panel.style.left = leftPx + "px";
            panel.style.top = topPx + "px";
          }
        };
        const checkVisible = () => {
          try {
            if (!panel.isConnected || !overlay.isConnected) {
              toastr.error("书签面板诊断：节点已被移除（isConnected=false）");
              return;
            }
            if (pinned) { pixelPin(); return; }
            const r = panel.getBoundingClientRect();
            const ih = w.innerHeight || 0;
            const iw = w.innerWidth || 0;
            const ok = r.width > 0 && r.height > 0 &&
              r.bottom <= ih + 2 && r.top >= -2 && r.left >= -2 && r.right <= iw + 2;
            if (!ok) {
              pixelPin();
              const r2 = panel.getBoundingClientRect();
              const ok2 = r2.width > 0 && r2.height > 0 &&
                r2.bottom <= ih + 2 && r2.top >= -2;
              if (!ok2) {
                toastr.error(`书签面板诊断：panel rect top=${Math.round(r2.top)} bottom=${Math.round(r2.bottom)} left=${Math.round(r2.left)} right=${Math.round(r2.right)} ${Math.round(r2.width)}x${Math.round(r2.height)}，innerHeight=${ih} innerWidth=${iw}`);
              }
            }
          } catch (e) {}
        };
        repositionPanel = () => {
          if (typeof w.requestAnimationFrame === "function") w.requestAnimationFrame(checkVisible);
          else setTimeout(checkVisible, 16);
        };
        const onResize = () => checkVisible();
        try { w.addEventListener("resize", onResize); } catch (e) {}
        try { w.visualViewport?.addEventListener("resize", onResize); } catch (e) {}
        cleanupListListeners = () => {
          try { w.removeEventListener("resize", onResize); } catch (e) {}
          try { w.visualViewport?.removeEventListener("resize", onResize); } catch (e) {}
        };
        repositionPanel();
      } catch (e) {
        console.error("[Quick-Platter] 书签面板打开失败:", e);
        try { toastr.error("书签面板打开失败：" + (e?.message || e)); } catch (_) {}
      }
    }

    return { toggle, isBookmarked, openList, load, saveImage };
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
      { id: "showMessageRange", label: "区间", angle: 0, icon: "fa-eye" },
      { id: "openBeautify", label: "美化", angle: 45, icon: "fa-wand-magic-sparkles" },
      { id: "scrollToTop", label: "回顶", angle: 90, icon: "fa-arrow-up" },
      { id: "deleteMessage", label: "删除", angle: 135, icon: "fa-trash-can" },
      { id: "editOrConfirm", label: "编辑", angle: 180, icon: "fa-pencil" },
      { id: "openPresetQuickMenu", label: "预设", angle: 225, icon: "fa-list" },
      { id: "scrollToBottom", label: "回底", angle: 270, icon: "fa-arrow-down" },
      { id: "toggleBookmark", label: "收藏", angle: 315, icon: "fa-bookmark" },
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
    let menuCloseTimer = null;
    let lastSelectedId = null;
    // 书签停留打开列表：容错计时（微抖滑出不清零）
    let bookmarkDwellTimer = null;   // 50ms tick
    let bookmarkDwellAccum = 0;      // 在按钮区内累计停留 ms
    let bookmarkDwellOutMs = 0;      // 连续滑出 ms，>=200 才清零
    let bookmarkDwellFired = false;  // 已触发开列表，松手不误收藏
    const BOOKMARK_DWELL_MS = 450;
    const BOOKMARK_DWELL_GRACE_MS = 200;

    const mapValue = (v, fl, fh, tl, th) => tl + ((th - tl) * (Math.max(fl, Math.min(v, fh)) - fl)) / (fh - fl);

    function injectMenuStyles() {
      const pDoc = parentWin().document;
      const p$ = parent$();
      const STYLE_ID = "radial-menu-styles";
      p$(`#${STYLE_ID}`, pDoc).remove();
      const styles = `<style id="${STYLE_ID}">
#${MENU_CONTAINER_ID}{--qp-fg:var(--SmartThemeBodyColor);--qp-bg:var(--SmartThemeBlurTintColor);--qp-accent:var(--SmartThemeQuoteColor, var(--SmartThemeHyperLinkColor, #4a69bd));--qp-danger:var(--SmartThemeEmColor, var(--SmartThemeQuoteColor, #4a69bd));position:fixed;top:0;left:0;width:100%;height:100%;z-index:9999;pointer-events:none;display:none;opacity:0;transform:scale(.72);transform-origin:var(--qp-cx,50%) var(--qp-cy,50%);transition:opacity .1s ease-in,transform .12s cubic-bezier(.4,0,1,1)}
#${MENU_CONTAINER_ID}::before{content:"";position:absolute;inset:0;background:radial-gradient(circle 132px at var(--qp-cx,50%) var(--qp-cy,50%),color-mix(in srgb, var(--qp-bg) 34%, transparent) 0%,color-mix(in srgb, var(--qp-bg) 16%, transparent) 58%,transparent 76%);pointer-events:none}
#${MENU_CONTAINER_ID}.is-open{opacity:1;transform:scale(1);transition:opacity .14s ease-out,transform .18s cubic-bezier(.22,1,.36,1)}
#${MENU_CONTAINER_ID}.is-closing{opacity:0;transform:scale(.84)}
#${MENU_CONTAINER_ID}.is-closing .${BUTTON_CLASS}{pointer-events:none}
.radial-menu-center{position:absolute;width:0;height:0;pointer-events:none}
.radial-menu-center::before{content:"";position:absolute;left:0;top:0;width:180px;height:180px;border-radius:50%;transform:translate(-50%,-50%);border:1px solid color-mix(in srgb, var(--qp-fg) 10%, transparent);pointer-events:none}
.radial-menu-center::after{content:"";position:absolute;left:0;top:0;width:8px;height:8px;border-radius:50%;transform:translate(-50%,-50%) scale(1);background:color-mix(in srgb, var(--qp-fg) 28%, transparent);opacity:1;pointer-events:none;transition:opacity .12s ease,transform .16s cubic-bezier(.22,1,.36,1)}
.radial-menu-center.has-selection::after{opacity:0;transform:translate(-50%,-50%) scale(.4)}
.radial-menu-label{position:absolute;left:0;top:0;display:inline-flex;align-items:center;justify-content:center;height:26px;padding:0 11px;border-radius:999px;white-space:nowrap;font-size:12px;font-weight:600;line-height:1;letter-spacing:.02em;color:var(--qp-fg);background:color-mix(in srgb, var(--qp-bg) 92%, transparent);border:1px solid color-mix(in srgb, var(--qp-fg) 16%, transparent);box-shadow:0 2px 10px rgba(0,0,0,.16);opacity:0;transform:translate(-50%,-50%) scale(.86);pointer-events:none;transition:opacity .12s ease,transform .16s cubic-bezier(.22,1,.36,1),background-color .12s ease,border-color .12s ease}
.radial-menu-center.has-selection .radial-menu-label{opacity:1;transform:translate(-50%,-50%) scale(1)}
.radial-menu-center.has-selection.is-danger .radial-menu-label{background:color-mix(in srgb, var(--qp-danger) 24%, var(--qp-bg));border-color:color-mix(in srgb, var(--qp-danger) 55%, transparent)}
.${BUTTON_CLASS}{--qp-btn-accent:var(--qp-accent);position:absolute;width:44px;height:44px;background:color-mix(in srgb, var(--qp-bg) 92%, transparent);backdrop-filter:blur(var(--SmartThemeBlurStrength, 8px));-webkit-backdrop-filter:blur(var(--SmartThemeBlurStrength, 8px));color:color-mix(in srgb, var(--qp-fg) 88%, transparent);border:1px solid color-mix(in srgb, var(--qp-fg) 18%, transparent);border-radius:50%;display:flex;align-items:center;justify-content:center;font-size:18px;line-height:1;pointer-events:auto;transition:transform .09s cubic-bezier(.22,1,.36,1),background-color .14s ease,border-color .14s ease,color .12s ease;transform:translate(-50%,-50%);box-shadow:0 2px 6px rgba(0,0,0,.14),0 8px 20px rgba(0,0,0,.18)}
#${MENU_CONTAINER_ID}.is-open .${BUTTON_CLASS}{will-change:transform}
.${BUTTON_CLASS}::after{content:"";position:absolute;inset:-6px;border-radius:50%;background:transparent;border:2px solid color-mix(in srgb, var(--qp-btn-accent) 68%, transparent);box-shadow:0 0 12px color-mix(in srgb, var(--qp-btn-accent) 32%, transparent);opacity:0;transform:scale(.84);pointer-events:none;transition:opacity .14s ease,transform .18s cubic-bezier(.22,1,.36,1)}
.${BUTTON_CLASS}.${SELECTED_CLASS}{background:color-mix(in srgb, var(--qp-btn-accent) 26%, var(--qp-bg));border-color:color-mix(in srgb, var(--qp-btn-accent) 68%, transparent);color:var(--qp-fg)}
.${BUTTON_CLASS}.${SELECTED_CLASS}::after{opacity:1;transform:scale(1)}
.${BUTTON_CLASS}[data-id='deleteMessage']{--qp-btn-accent:var(--qp-danger);border-color:color-mix(in srgb, var(--qp-danger) 28%, transparent)}
.${BUTTON_CLASS}[data-id='deleteMessage'].${SELECTED_CLASS}{background:color-mix(in srgb, var(--qp-danger) 30%, var(--qp-bg));border-color:color-mix(in srgb, var(--qp-danger) 75%, transparent)}
.${BUTTON_CLASS}.dwell-fired{transform:translate(-50%,-50%) scale(1.5) !important;background:color-mix(in srgb, var(--qp-btn-accent) 34%, var(--qp-bg));border-color:color-mix(in srgb, var(--qp-btn-accent) 75%, transparent);color:var(--qp-fg)}
.${BUTTON_CLASS}.dwell-fired::after{opacity:1;transform:scale(1)}
</style>`;
      p$(pDoc.head).append(styles);
    }

    function createMenuUI() {
      const pDoc = parentWin().document;
      const p$ = parent$();
      p$(`#${MENU_CONTAINER_ID}`, pDoc).remove();
      const $container = p$("<div/>", { id: MENU_CONTAINER_ID });
      $container.append(p$("<div/>", { class: "radial-menu-center" }).html('<span class="radial-menu-label"></span>'));
      BUTTONS_CONFIG.forEach((cfg) => {
        $container.append(p$("<div/>", { class: BUTTON_CLASS, "data-id": cfg.id }).html(`<i class="fa-solid ${cfg.icon}"></i>`));
      });
      $container.appendTo(p$("body", pDoc));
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

    // ===== 编辑定位 v2：focus 抑制 + 会话级守卫 =====
    // 调研结论：Chrome 移动端 textarea focus 的滚动是浏览器内部行为，
    // 不经 scrollTop setter，事后纠正拦不住。解法：
    // 1) patch focus：#curEditTextarea 程序化 focus 注入 preventScroll；
    // 2) scrollTop setter 守卫 init 装一次常驻，编辑会话期间 active；
    // 3) resize/visualViewport 变化时按消息偏移锚点恢复；
    // 4) 触摸改意图制，用户滑动只让行 700ms 不拆守卫；
    // 5) 原生 ✓/取消退出也走快照恢复。
    const editGuard = {
      installed: false,
      chat: null,
      anchorMesid: null,
      anchorDist: 0,       // 目标点距 #chat 顶边（视口坐标）
      anchorRatio: 0.5,    // 目标点在整条消息高度中的比例（近似段落位置）
      anchorScrollTop: 0,
      activeUntil: 0,
      transitionUntil: 0,  // 退出后纠正窗口；编辑期间则全程钉死聊天区
      phase: "idle",       // entering / editing / exiting
      anchorBottomDist: null,
      textareaAligned: false,
      chatAligned: false,
      userIntentUntil: 0,
      bypass: false,
      origDesc: null,
      timers: [],

      isActive() {
        const w = parentWin();
        return !!w.document.querySelector("#curEditTextarea") || Date.now() < this.activeUntil;
      },

      snapshot(el, pointY = null) {
        const w = parentWin();
        const chat = w.document.querySelector(EXT.selectors.chat);
        if (!chat || !el) return;
        this.chat = chat;
        this.anchorMesid = el.getAttribute?.("mesid");
        const cr = chat.getBoundingClientRect();
        const er = el.getBoundingClientRect();
        const ta = el.querySelector?.("#curEditTextarea");
        this.anchorBottomDist = er.bottom - cr.top;
        if (ta) {
          this.phase = "exiting";
          // 退出编辑：以编辑框当前可见区域 + 手指落点近似所在段落。
          // 不用光标比例：没点过编辑框时光标常停在文末，会把人送到底部。
          const tr = ta.getBoundingClientRect();
          const y = pointY ?? (tr.top + tr.height / 2);
          const within = tr.height > 0 ? Math.max(0, Math.min(1, (y - tr.top) / tr.height)) : 0.5;
          if (ta.scrollHeight > ta.clientHeight) {
            const visibleFraction = ta.clientHeight / ta.scrollHeight;
            this.anchorRatio = Math.max(0, Math.min(1,
              ta.scrollTop / ta.scrollHeight + within * visibleFraction));
          } else {
            this.anchorRatio = within;
          }
          this.anchorDist = y - cr.top;
        } else {
          this.phase = "entering";
          // 进入编辑：以手指落点在消息中的高度比例近似所在段落
          const y = pointY ?? (er.top + er.height / 2);
          this.anchorRatio = er.height > 0
            ? Math.max(0, Math.min(1, (y - er.top) / er.height)) : 0.5;
          this.anchorDist = y - cr.top;
        }
        // 目标点别贴屏幕最上/最下，留一点上下文
        this.anchorDist = Math.max(72, Math.min(Math.max(72, cr.height - 96), this.anchorDist));
        this.anchorScrollTop = chat.scrollTop;
        this.textareaAligned = false;
        this.chatAligned = false;
      },

      restore() {
        const w = parentWin();
        const chat = this.chat || w.document.querySelector(EXT.selectors.chat);
        if (!chat || !this.isActive()) return;
        if (Date.now() < this.userIntentUntil) return;
        const editor = w.document.querySelector("#curEditTextarea");
        if (!editor && Date.now() > this.transitionUntil) return;
        let target = this.anchorScrollTop;
        const el = this.anchorMesid !== null && this.anchorMesid !== undefined
          ? w.document.querySelector(`#chat .mes[mesid="${this.anchorMesid}"]`) : null;
        if (editor && this.phase === "editing" && this.chatAligned) {
          target = this.anchorScrollTop; // 编辑期间钉死，只拦程序化滚动
        } else if (el) {
          const cr = chat.getBoundingClientRect();
          const er = el.getBoundingClientRect();
          if (!editor && this.phase === "exiting" && this.anchorBottomDist !== null
              && this.anchorBottomDist >= 0 && this.anchorBottomDist <= cr.height) {
            // 消息底部退出时在屏幕内：按底部锚点对齐
            target = chat.scrollTop + (er.bottom - cr.top) - this.anchorBottomDist;
          } else {
            const contentPoint = chat.scrollTop + (er.top - cr.top) + er.height * this.anchorRatio;
            target = contentPoint - this.anchorDist;
          }
          const ta = el.querySelector?.("#curEditTextarea");
          if (ta && !this.textareaAligned && ta.scrollHeight > ta.clientHeight) {
            ta.scrollTop = this.anchorRatio * (ta.scrollHeight - ta.clientHeight);
            this.textareaAligned = true;
          }
        }
        if (Math.abs(chat.scrollTop - target) > 2) {
          this.bypass = true;
          try {
            if (this.origDesc) this.origDesc.set.call(chat, target);
            else chat.scrollTop = target;
          } finally { this.bypass = false; }
        }
        this.anchorScrollTop = chat.scrollTop;
        if (editor && this.phase === "entering") {
          this.phase = "editing";
          this.chatAligned = true;
        }
      },

      scheduleRestore() {
        const w = parentWin();
        w.requestAnimationFrame?.(() => this.restore());
        [0, 50, 160, 360, 800, 1200, 2000, 3000].forEach((ms) => {
          const t = setTimeout(() => this.restore(), ms);
          this.timers.push(t);
        });
      },

      arm(el, holdMs = 5000, pointY = null) {
        this.snapshot(el, pointY);
        this.activeUntil = Date.now() + holdMs;
        this.transitionUntil = Date.now() + 3200;
        this.scheduleRestore();
      },

      install() {
        if (this.installed) return;
        const w = parentWin();
        const proto = w.Element?.prototype;
        if (!proto) return;
        this.installed = true;
        const guard = this;

        // scrollTop setter 守卫（常驻，带标记防重复/防与柏宝箱叠罗汉）
        const desc = Object.getOwnPropertyDescriptor(proto, "scrollTop");
        if (desc?.set && !desc.set.__quickPlatterGuard) {
          this.origDesc = desc;
          const setter = function (v) {
            if (!guard.bypass && guard.chat && this === guard.chat && guard.isActive()
                && (guard.phase === "editing" || Date.now() <= guard.transitionUntil)
                && Date.now() >= guard.userIntentUntil
                && Math.abs(Number(v) - guard.anchorScrollTop) > 2) {
              return; // 吞掉偏离锚点的程序化写入
            }
            return desc.set.call(this, v);
          };
          setter.__quickPlatterGuard = true;
          try {
            Object.defineProperty(proto, "scrollTop", { configurable: true, enumerable: desc.enumerable, get: desc.get, set: setter });
          } catch (e) {}
        } else if (desc?.set) {
          this.origDesc = desc; // 已有守卫（含柏宝箱），不叠加
        }

        // focus 层：编辑框程序化 focus 注入 preventScroll
        const hproto = w.HTMLElement?.prototype;
        if (hproto && !hproto.focus.__quickPlatterGuard) {
          const origFocus = hproto.focus;
          const patched = function (opts) {
            if (this.id === "curEditTextarea") {
              const merged = { ...(opts || {}), preventScroll: true };
              const r = origFocus.call(this, merged);
              guard.scheduleRestore();
              return r;
            }
            return origFocus.call(this, opts);
          };
          patched.__quickPlatterGuard = true;
          hproto.focus = patched;
        }

        const doc = w.document;
        // 进入编辑：原生按钮点击前快照
        doc.addEventListener("click", (e) => {
          const editBtn = e.target.closest?.(".mes_edit");
          const doneBtn = e.target.closest?.(".mes_edit_done, .mes_edit_cancel");
          const card = e.target.closest?.(".mes");
          const alreadyArmed = card && guard.anchorMesid === card.getAttribute?.("mesid")
            && Date.now() <= guard.transitionUntil;
          if (!alreadyArmed && editBtn && card) guard.arm(card, 60000, e.clientY || null);
          else if (!alreadyArmed && doneBtn && card) { guard.arm(card, 5000, e.clientY || null); }
        }, true);

        // 编辑框出现/消失维护会话
        if (typeof w.MutationObserver === "function") {
          let hadEditor = false;
          const mo = new w.MutationObserver(() => {
            const has = !!doc.querySelector("#curEditTextarea");
            if (has && !hadEditor) { guard.activeUntil = Date.now() + 60000; guard.transitionUntil = Math.max(guard.transitionUntil, Date.now() + 3000); if (guard.phase === "idle") guard.phase = "entering"; guard.scheduleRestore(); }
            if (!has && hadEditor) { guard.activeUntil = Date.now() + 5000; guard.transitionUntil = Math.max(guard.transitionUntil, Date.now() + 3000); if (guard.phase !== "exiting") guard.phase = "exiting"; guard.scheduleRestore(); }
            hadEditor = has;
          });
          const chat = doc.querySelector(EXT.selectors.chat);
          if (chat) mo.observe(chat, { childList: true, subtree: true });
          else mo.observe(doc.body, { childList: true, subtree: true });
        }

        // 键盘弹起/收起、尺寸变化时恢复
        const onResize = () => { if (guard.isActive()) guard.scheduleRestore(); };
        w.addEventListener("resize", onResize);
        w.visualViewport?.addEventListener?.("resize", onResize);
        w.visualViewport?.addEventListener?.("scroll", onResize);
        if (typeof w.ResizeObserver === "function") {
          const chat = doc.querySelector(EXT.selectors.chat);
          if (chat) new w.ResizeObserver(onResize).observe(chat);
        }

        // 触摸意图制：用户在聊天区滑动让行 700ms，过期锚点跟随；编辑框内触摸不算
        let touchY = null;
        doc.addEventListener("touchstart", (e) => {
          if (e.target.closest?.("#curEditTextarea")) { touchY = null; return; }
          touchY = e.touches?.[0]?.clientY ?? null;
        }, true);
        doc.addEventListener("touchmove", (e) => {
          if (touchY === null || e.target.closest?.("#curEditTextarea")) return;
          const y = e.touches?.[0]?.clientY;
          if (y !== undefined && Math.abs(y - touchY) > 12) {
            guard.userIntentUntil = Date.now() + 700;
            setTimeout(() => {
              // 意图期结束：锚点跟随用户当前位置
              const chat = doc.querySelector(EXT.selectors.chat);
              if (chat && Date.now() >= guard.userIntentUntil) {
                guard.anchorScrollTop = chat.scrollTop;
                if (doc.querySelector("#curEditTextarea")) { guard.phase = "editing"; guard.chatAligned = true; }
              }
            }, 720);
          }
        }, true);
        doc.addEventListener("wheel", () => {
          guard.userIntentUntil = Date.now() + 700;
          setTimeout(() => {
            const chat = doc.querySelector(EXT.selectors.chat);
            if (chat && Date.now() >= guard.userIntentUntil) guard.anchorScrollTop = chat.scrollTop;
          }, 720);
        }, true);
        log("编辑定位守卫已安装");
      },
    };

    // 编辑进/出：先快照开守卫，再触发 ST 的编辑切换
    function preserveScrollAround(el, action, pointY = null) {
      editGuard.arm(el, 60000, pointY);
      action();
      editGuard.scheduleRestore();
    }

    function editOrConfirm() {
      if (!longPressedCard) return;
      const card = longPressedCard;
      const $m = parent$()(card);
      const $e = $m.find(EXT.selectors.messageEditBtn);
      if ($e.length && $e.is(":visible")) preserveScrollAround(card, () => $e.trigger("click"), pressCoords.y);
      else {
        const $d = $m.find(EXT.selectors.messageDoneBtn);
        if ($d.length) preserveScrollAround(card, () => $d.trigger("click"), pressCoords.y);
        else toastr.error("操作失败");
      }
    }

    function isMessageEditing($mes) {
      return $mes.find(EXT.selectors.messageDoneBtn).length > 0 && $mes.find(EXT.selectors.messageDoneBtn).is(":visible");
    }

    function saveMessageEdit($mes, pointY = null) {
      const $doneBtn = $mes.find(EXT.selectors.messageDoneBtn);
      if ($doneBtn.length && $doneBtn.is(":visible")) {
        preserveScrollAround($mes[0], () => $doneBtn.trigger("click"), pointY);
        toastr.success("已保存编辑");
        return true;
      }
      return false;
    }

    function resetBookmarkDwell() {
      if (bookmarkDwellTimer) { clearInterval(bookmarkDwellTimer); bookmarkDwellTimer = null; }
      bookmarkDwellAccum = 0;
      bookmarkDwellOutMs = 0;
    }

    function fireBookmarkDwell() {
      bookmarkDwellFired = true;
      resetBookmarkDwell();
      try { parentWin().navigator?.vibrate?.(40); } catch (e) {}
      const $btn = parent$()(`#${MENU_CONTAINER_ID} .${BUTTON_CLASS}[data-id="toggleBookmark"]`);
      $btn.addClass("dwell-fired");
      // 放大反馈一瞬再开列表；menuVisible 先关，松手不会误触发收藏
      setTimeout(() => {
        $btn.removeClass("dwell-fired");
        parent$()(`#${MENU_CONTAINER_ID}`).hide();
        menuVisible = false; selectedButton = null; longPressedCard = null;
        Bookmarks.openList();
      }, 140);
    }

    // 停留判定：手指进入书签按钮区（半径放宽）开始累计，
    // 短暂滑出（<200ms，手指微抖）不清零，累计 450ms 触发。
    // 用 interval tick 而非 touchmove，手指静止停留也能计时。
    function updateBookmarkDwell() {
      if (bookmarkDwellFired || !menuVisible) return;
      const bm = buttonDataCache.find((b) => parent$()(b.element).data("id") === "toggleBookmark");
      if (!bm) return;
      const dist = Math.hypot(bm.center.x - fingerCoords.x, bm.center.y - fingerCoords.y);
      const inZone = dist < bm.radius + 16;
      if (inZone && !bookmarkDwellTimer) {
        bookmarkDwellTimer = setInterval(() => {
          if (!menuVisible || bookmarkDwellFired) { resetBookmarkDwell(); return; }
          const d = Math.hypot(bm.center.x - fingerCoords.x, bm.center.y - fingerCoords.y);
          if (d < bm.radius + 16) {
            bookmarkDwellAccum += 50;
            bookmarkDwellOutMs = 0;
            if (bookmarkDwellAccum >= BOOKMARK_DWELL_MS) fireBookmarkDwell();
          } else {
            bookmarkDwellOutMs += 50;
            if (bookmarkDwellOutMs >= BOOKMARK_DWELL_GRACE_MS) resetBookmarkDwell();
          }
        }, 50);
      }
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
      const selId = sel ? parent$()(sel).data("id") : null;
      if (selId !== lastSelectedId) {
        lastSelectedId = selId;
        const $center = parent$()(`#${MENU_CONTAINER_ID} .radial-menu-center`);
        const cfg = BUTTONS_CONFIG.find((c) => c.id === selId);
        $center.toggleClass("has-selection", !!cfg)
          .toggleClass("is-danger", selId === "deleteMessage")
          .find(".radial-menu-label").text(cfg ? cfg.label : "");
      }
      animationFrameId = null;
      updateBookmarkDwell();
    }

    function onTouchMove(e) {
      const t = e.originalEvent.touches[0];

      if (isEditingMode && editingMesElement) {
        const deltaX = t.clientX - pressCoords.x;
        const deltaY = Math.abs(t.clientY - pressCoords.y);
        if (deltaX > SWIPE_THRESHOLD && deltaY < 50) {
          saveMessageEdit(parent$()(editingMesElement), t.clientY);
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

        if (menuCloseTimer) { clearTimeout(menuCloseTimer); menuCloseTimer = null; }
        lastSelectedId = null;
        $c.removeClass("is-open is-closing");
        $c[0].style.setProperty("--qp-cx", `${pressCoords.x}px`);
        $c[0].style.setProperty("--qp-cy", `${pressCoords.y}px`);
        $c.find(".radial-menu-center")
          .removeClass("has-selection is-danger")
          .css({ left: `${pressCoords.x}px`, top: `${pressCoords.y}px` })
          .find(".radial-menu-label").text("");
        bookmarkDwellFired = false;
        resetBookmarkDwell();
        // 书签按钮图标状态：已收藏实心+高亮
        const mesid = longPressedCard?.getAttribute?.("mesid");
        const $bm = $c.find(`.${BUTTON_CLASS}[data-id="toggleBookmark"] i`);
        $bm.attr("class", Bookmarks.isBookmarked(mesid) ? "fa-solid fa-bookmark" : "fa-regular fa-bookmark");
        $c.show();
        parentWin().requestAnimationFrame(() => $c.addClass("is-open"));
      }, LONG_PRESS_DURATION);
    }

    function onTouchEnd() {
      resetBookmarkDwell();
      if (bookmarkDwellFired) { bookmarkDwellFired = false; isPossiblyLongPress = false; return; }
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
              case "openBeautify":
                PresetTagger.openBeautifyPanel();
                break;
              case "openPresetQuickMenu":
                PresetTagger.openQuickMenu();
                break;
              case "toggleBookmark": {
                const nowOn = Bookmarks.toggle(longPressedCard);
                // 立即同步轮盘图标，不等下次长按重开
                try {
                  parent$()(`#${MENU_CONTAINER_ID} .${BUTTON_CLASS}[data-id="toggleBookmark"] i`)
                    .attr("class", nowOn ? "fa-solid fa-bookmark" : "fa-regular fa-bookmark");
                } catch (e) {}
                break;
              }
            }
          } catch (err) {
            console.error(`${EXT.logPrefix} RadialMenu error:`, err);
            toastr.error("操作出错");
          }
        }

        const $c = parent$()(`#${MENU_CONTAINER_ID}`);
        $c.removeClass("is-open").addClass("is-closing");
        if (menuCloseTimer) clearTimeout(menuCloseTimer);
        menuCloseTimer = setTimeout(() => { $c.hide().removeClass("is-closing"); menuCloseTimer = null; }, 130);
        parent$()(`.${BUTTON_CLASS}`).removeClass(SELECTED_CLASS).css("transform", "translate(-50%, -50%) scale(1)");
        lastSelectedId = null;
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
      try { editGuard.install(); } catch (e) { console.warn(EXT.logPrefix, "editGuard install failed", e); }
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
