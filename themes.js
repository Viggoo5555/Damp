/* Damp theme coins.
   Play games, earn coins, spend them on a new coat of paint for the site.
   The wallet lives on this device (localStorage), so it works signed out. */
(function () {
  var KEY = "damp-coins-v1";

  // deep/pane/mist/fog/lamp double as the little preview in the shop.
  var THEMES = [
    { id: "damp", name: "Damp", price: 0, blurb: "The house look: wet slate and sodium light.",
      deep: "#071116", pane: "#11222b", mist: "#edf4f1", fog: "#91a6ab", lamp: "#f2c65e" },
    { id: "moss", name: "Moss", price: 80, blurb: "Wet stone under a green lamp.",
      deep: "#050f0b", pane: "#0f2318", mist: "#e9f4e7", fog: "#93ab97", lamp: "#a8d96b" },
    { id: "sodium", name: "Sodium", price: 120, blurb: "Streetlight amber on cold asphalt.",
      deep: "#140d08", pane: "#241710", mist: "#f6e8d6", fog: "#ad9a85", lamp: "#ff9a3c" },
    { id: "vapor", name: "Vapor", price: 180, blurb: "Late-night arcade: violet, pink, cyan.",
      deep: "#0b0715", pane: "#170f2b", mist: "#efe8ff", fog: "#a99bc9", lamp: "#ff5fa2" },
    { id: "arcade", name: "Arcade", price: 240, blurb: "Black glass and CRT green.",
      deep: "#050a06", pane: "#0b1710", mist: "#e7ffe9", fog: "#7fa98a", lamp: "#4dffa6" },
    { id: "paper", name: "Paper", price: 320, blurb: "Morning review: warm paper, dark ink.",
      deep: "#efe6d6", pane: "#fffaf0", mist: "#241d16", fog: "#6d5f4d", lamp: "#b04a2a" }
  ];

  var EARN = { visit: 10, game: 5, gamesPerDay: 5, daily: 25, streakStep: 2, streakMax: 5 };

  function byId(id) { return document.getElementById(id); }
  function pad(n) { return n < 10 ? "0" + n : String(n); }

  function dayKey(date) {
    var d = date || new Date();
    return d.getFullYear() + "-" + pad(d.getMonth() + 1) + "-" + pad(d.getDate());
  }

  function yesterdayKey() {
    var d = new Date();
    d.setDate(d.getDate() - 1);
    return dayKey(d);
  }

  function isTheme(id) {
    return THEMES.some(function (theme) { return theme.id === id; });
  }

  function themeOf(id) {
    return THEMES.filter(function (theme) { return theme.id === id; })[0] || THEMES[0];
  }

  function read() {
    var base = { coins: 0, owned: ["damp"], theme: "damp", day: "", streak: 0, played: [], daily: false };
    var saved = null;
    try { saved = JSON.parse(localStorage.getItem(KEY) || "null"); } catch (error) { saved = null; }
    if (!saved || typeof saved !== "object") return base;
    base.coins = Math.max(0, Math.floor(Number(saved.coins) || 0));
    base.owned = Array.isArray(saved.owned) ? saved.owned.filter(isTheme) : [];
    if (base.owned.indexOf("damp") < 0) base.owned.unshift("damp");
    base.theme = isTheme(saved.theme) ? saved.theme : "damp";
    if (base.owned.indexOf(base.theme) < 0) base.theme = "damp";
    base.day = typeof saved.day === "string" ? saved.day : "";
    base.streak = Math.max(0, Math.floor(Number(saved.streak) || 0));
    base.played = Array.isArray(saved.played) ? saved.played.filter(function (id) { return typeof id === "string"; }) : [];
    base.daily = !!saved.daily;
    return base;
  }

  var state = read();

  function save() {
    try { localStorage.setItem(KEY, JSON.stringify(state)); } catch (error) { /* storage off */ }
  }

  function apply() {
    var theme = themeOf(state.theme);
    document.documentElement.setAttribute("data-theme", theme.id);
    var meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute("content", theme.deep);
    // The tab wears the theme too, so a shelf of Damp tabs is readable at a glance
    var icon = document.querySelector('link[rel="icon"]');
    if (icon) {
      icon.href = "data:image/svg+xml," + encodeURIComponent(
        '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">' +
        '<rect width="64" height="64" rx="12" fill="' + theme.deep + '"/>' +
        '<path d="M32 9c8 12 14 19 14 28a14 14 0 0 1-28 0c0-9 6-16 14-28z" fill="' + theme.lamp + '"/>' +
        '</svg>'
      );
    }
  }

  // A slug that matches the one script.js puts in the recent list.
  function slugOf(game) {
    if (!game) return "";
    if (typeof slug === "function") {
      try { return slug(game); } catch (error) { /* fall through */ }
    }
    return String(game.file || game.title || "").toLowerCase()
      .replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
  }

  function catalogue() {
    try { return typeof games !== "undefined" && Array.isArray(games) ? games : []; } catch (error) { return []; }
  }

  function hash(text) {
    var value = 2166136261;
    for (var i = 0; i < text.length; i += 1) {
      value ^= text.charCodeAt(i);
      value = Math.imul(value, 16777619);
    }
    return value >>> 0;
  }

  // Game of the day: same pick for everyone, no server needed.
  function dailyGame() {
    var list = catalogue().filter(function (game) { return !game.hidden; });
    if (!list.length) return null;
    return list[hash(dayKey()) % list.length];
  }

  function dailyLine() {
    var game = dailyGame();
    if (!game) return "";
    var parts = ["Today's game: " + game.title];
    parts.push(state.daily ? "bonus claimed" : "+" + EARN.daily + " coins the first time you play it");
    if (state.streak > 1) parts.push("day " + state.streak + " streak");
    return parts.join(" \u00b7 ");
  }

  function announce(text) {
    var wallet = byId("wallet");
    if (!wallet) return;
    var old = wallet.querySelector(".coin-bump");
    if (old) old.remove();
    var note = document.createElement("span");
    note.className = "coin-bump";
    note.setAttribute("aria-hidden", "true");
    note.textContent = text;
    wallet.appendChild(note);
    note.addEventListener("animationend", function () { note.remove(); });
  }

  function say(text) {
    var box = byId("shop-msg");
    if (box) box.textContent = text || "";
  }

  function visit() {
    var today = dayKey();
    if (state.day === today) return;
    var streak = state.day === yesterdayKey() ? state.streak + 1 : 1;
    state.streak = streak;
    state.day = today;
    state.played = [];
    state.daily = false;
    var gained = EARN.visit + Math.min(streak - 1, EARN.streakMax) * EARN.streakStep;
    state.coins += gained;
    save();
    render();
    announce("+" + gained);
  }

  // Called by script.js whenever a game is opened.
  function play(game) {
    if (!game) return;
    if (state.day !== dayKey()) visit();
    var id = slugOf(game);
    var gained = 0;
    if (state.played.indexOf(id) < 0 && state.played.length < EARN.gamesPerDay) {
      state.played.push(id);
      gained += EARN.game;
    }
    var daily = dailyGame();
    if (!state.daily && daily && slugOf(daily) === id) {
      state.daily = true;
      gained += EARN.daily;
    }
    if (!gained) return;
    state.coins += gained;
    save();
    render();
    announce("+" + gained);
  }

  function equip(id) {
    if (state.owned.indexOf(id) < 0) return;
    state.theme = id;
    save();
    apply();
    render();
    say(themeOf(id).name + " is on.");
  }

  function buy(id) {
    var theme = themeOf(id);
    if (state.owned.indexOf(id) >= 0) { equip(id); return; }
    if (state.coins < theme.price) {
      say(theme.name + " costs " + theme.price + " coins. You need " + (theme.price - state.coins) + " more.");
      return;
    }
    state.coins -= theme.price;
    state.owned.push(id);
    state.theme = id;
    save();
    apply();
    render();
    say(theme.name + " is yours, with " + state.coins + " coins left.");
  }

  function themeCard(theme) {
    var owned = state.owned.indexOf(theme.id) >= 0;
    var active = state.theme === theme.id;

    var card = document.createElement("article");
    card.className = "theme-card" + (active ? " is-active" : "");
    card.dataset.themeId = theme.id;
    ["deep", "pane", "mist", "fog", "lamp"].forEach(function (key) {
      card.style.setProperty("--t-" + key, theme[key]);
    });

    var preview = document.createElement("div");
    preview.className = "theme-preview";
    preview.setAttribute("aria-hidden", "true");
    var top = document.createElement("div");
    top.className = "theme-preview-top";
    var dot = document.createElement("span");
    dot.className = "theme-preview-dot";
    var bar = document.createElement("span");
    bar.className = "theme-preview-bar";
    top.append(dot, bar);
    var line = document.createElement("span");
    line.className = "theme-preview-line";
    var shortLine = document.createElement("span");
    shortLine.className = "theme-preview-line short";
    var pill = document.createElement("span");
    pill.className = "theme-preview-pill";
    preview.append(top, line, shortLine, pill);

    var meta = document.createElement("div");
    meta.className = "theme-meta";
    var title = document.createElement("h3");
    title.textContent = theme.name;
    var blurb = document.createElement("p");
    blurb.textContent = theme.blurb;
    var button = document.createElement("button");
    button.type = "button";
    if (active) {
      button.textContent = "Equipped";
      button.className = "is-active";
      button.disabled = true;
      button.setAttribute("aria-pressed", "true");
    } else if (owned) {
      button.textContent = "Use";
      button.setAttribute("aria-pressed", "false");
    } else {
      button.textContent = theme.price + " coins";
      button.className = "is-buy";
      button.disabled = state.coins < theme.price;
      if (button.disabled) button.title = "Keep playing to afford this one";
    }
    button.addEventListener("click", function () {
      if (state.owned.indexOf(theme.id) >= 0) equip(theme.id); else buy(theme.id);
    });
    meta.append(title, blurb, button);
    card.append(preview, meta);
    return card;
  }

  function renderGrid() {
    var grid = byId("theme-grid");
    if (!grid) return;
    grid.replaceChildren.apply(grid, THEMES.map(themeCard));
  }

  // The strip between the hero and the shelf: the day's game and what it pays.
  function renderDaily() {
    var section = byId("daily");
    if (!section) return;
    var game = dailyGame();
    if (!game) { section.hidden = true; return; }
    section.hidden = false;
    byId("daily-game").textContent = game.title;
    var note = state.daily ? "Bonus claimed today \u2014 play it again anyway." : "Play it today for " + EARN.daily + " coins.";
    if (state.streak > 1) note += " Day " + state.streak + " streak.";
    byId("daily-note").textContent = note;
    var link = byId("daily-link");
    link.href = "#play=" + slugOf(game);
    link.setAttribute("aria-label", "Game of the day: " + game.title + ". " + note);
    var art = byId("daily-art");
    if (game.image) {
      art.src = encodeURI(game.image);
      art.hidden = false;
    } else {
      art.hidden = true;
    }
  }

  function render() {
    renderDaily();
    var count = byId("wallet-count");
    if (count) count.textContent = String(state.coins);
    var wallet = byId("wallet");
    if (wallet) wallet.setAttribute("aria-label", "Theme coins: " + state.coins + ". Open the theme shop");
    var shopCoins = byId("shop-coins");
    if (shopCoins) shopCoins.textContent = String(state.coins);
    var daily = byId("shop-daily");
    if (daily) daily.textContent = dailyLine();
    if (shop && shop.open) renderGrid();
  }

  var shop = byId("shop");

  function openShop() {
    if (!shop) return;
    say("");
    if (typeof shop.showModal === "function") shop.showModal();
    else shop.setAttribute("open", "");
    render();
  }

  apply();
  visit();
  render();

  var walletButton = byId("wallet");
  if (walletButton) walletButton.addEventListener("click", openShop);

  var closeButton = byId("shop-close");
  if (closeButton) closeButton.addEventListener("click", function () { if (shop) shop.close(); });

  if (shop) {
    shop.addEventListener("click", function (event) {
      if (event.target === shop) shop.close();
    });
  }

  window.addEventListener("storage", function (event) {
    if (event.key !== KEY) return;
    state = read();
    apply();
    render();
  });

  window.DampCoins = { play: play, open: openShop, refresh: render };
})();
