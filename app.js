const API = "/api";
const FREE_DELIVERY_THRESHOLD = 999;
const DELIVERY_FEE = 79;
const PLACEHOLDER_IMG = "https://placehold.co/600x450/edf1e9/3f5d42?text=ShopSphere";

let token = localStorage.getItem("ss_token") || "";
let currentUser = JSON.parse(localStorage.getItem("ss_user") || "null");
let cart = JSON.parse(localStorage.getItem("ss_cart") || "[]");
let products = [];
let allCategories = ["All"];
let selectedCategory = "All";
let appliedPromo = null; // { code, discount, description, type, value }
let activeAdminTab = "overview";
let adminOrdersCache = [];
let adminProductsCache = [];
let userOrdersCache = [];
let searchTimer = null;
let selectedReviewRating = 5;
let detailQty = 1;
let editingProductId = null;
let currentDetailProduct = null;

const money = n => "₹" + Number(n || 0).toLocaleString("en-IN", { maximumFractionDigits: 2 });
const safe = v => String(v ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const safeImg = url => {
  const s = String(url || "").trim();
  if (/^https?:\/\//i.test(s) || s.startsWith("/")) return safe(s);
  return PLACEHOLDER_IMG;
};
const headers = () => ({
  "Content-Type": "application/json",
  ...(token ? { Authorization: "Bearer " + token } : {})
});
const starsHtml = avg => {
  const full = Math.round(Number(avg) || 0);
  return "★".repeat(Math.max(0, Math.min(5, full))) + "☆".repeat(Math.max(0, 5 - full));
};

async function request(url, options = {}) {
  const res = await fetch(API + url, { ...options, headers: { ...headers(), ...(options.headers || {}) } });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.message || "Something went wrong.");
  return data;
}

let toastTimer = null;
function toast(message) {
  const el = document.getElementById("toast");
  el.textContent = message;
  el.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove("show"), 2800);
}

function saveUser(u, newToken) {
  currentUser = u;
  if (newToken) {
    token = newToken;
    localStorage.setItem("ss_token", token);
  }
  if (u) localStorage.setItem("ss_user", JSON.stringify(u));
  else localStorage.removeItem("ss_user");
  updateHeader();
}

function saveCart() {
  localStorage.setItem("ss_cart", JSON.stringify(cart));
  updateHeader();
}

function cartSubtotal() {
  return Math.round(cart.reduce((s, x) => s + Number(x.price) * x.quantity, 0) * 100) / 100;
}

function computeTotals() {
  const subtotal = cartSubtotal();
  const discount = appliedPromo ? Math.min(subtotal, Number(appliedPromo.discount || 0)) : 0;
  const afterDiscount = Math.max(0, subtotal - discount);
  const deliveryFee = subtotal === 0 ? 0 : (afterDiscount >= FREE_DELIVERY_THRESHOLD ? 0 : DELIVERY_FEE);
  return { subtotal, discount, deliveryFee, total: Math.round((afterDiscount + deliveryFee) * 100) / 100 };
}

function updateHeader() {
  document.getElementById("cartCount").textContent = cart.reduce((s, x) => s + x.quantity, 0);
  const wishCount = currentUser?.wishlist?.length || 0;
  const wishEl = document.getElementById("wishCount");
  wishEl.textContent = wishCount;
  wishEl.classList.toggle("hidden", wishCount === 0);

  document.getElementById("accountBtn").classList.toggle("hidden", !!currentUser);
  document.getElementById("logoutBtn").classList.toggle("hidden", !currentUser);
  document.getElementById("profileNav").classList.toggle("hidden", !currentUser);
  document.getElementById("adminNav").classList.toggle("hidden", currentUser?.role !== "admin");
}

function showPage(page) {
  document.querySelectorAll(".page").forEach(x => x.classList.add("hidden"));
  const target = document.getElementById(page + "Page");
  if (!target) return;
  target.classList.remove("hidden");

  document.querySelectorAll("#mainNav a").forEach(a => {
    a.classList.toggle("active", a.dataset.nav === page);
  });

  if (page === "shop") loadProducts();
  if (page === "wishlist") loadWishlist();
  if (page === "cart") renderCart();
  if (page === "checkout") renderCheckout();
  if (page === "orders") loadOrders();
  if (page === "profile") renderProfile();
  if (page === "admin") loadAdmin();
  window.scrollTo({ top: 0, behavior: "smooth" });
}

function applyQuickPromo() {
  navigator.clipboard?.writeText("WELCOME10").catch(() => {});
  toast("Copied WELCOME10 — apply it at checkout!");
}

// ==================== STOREFRONT ====================
async function syncSession() {
  if (!token) return;
  try {
    const data = await request("/auth/me");
    saveUser(data.user);
  } catch {
    token = "";
    saveUser(null);
    localStorage.removeItem("ss_token");
  }
}

async function loadCategories() {
  try {
    allCategories = await request("/products/categories");
    if (!allCategories.includes(selectedCategory)) selectedCategory = "All";
    renderCategories();
  } catch {
    allCategories = ["All"];
    renderCategories();
  }
}

function renderCategories() {
  const el = document.getElementById("categories");
  el.innerHTML = allCategories.map(c =>
    `<button class="category ${selectedCategory === c ? "active" : ""}" data-cat="${safe(c)}" role="tab" aria-selected="${selectedCategory === c}">${safe(c)}</button>`
  ).join("");
  el.querySelectorAll("button[data-cat]").forEach(btn => {
    btn.addEventListener("click", () => {
      selectedCategory = btn.dataset.cat;
      renderCategories();
      loadProducts();
    });
  });
}

function debouncedLoadProducts() {
  clearTimeout(searchTimer);
  searchTimer = setTimeout(loadProducts, 220);
}

function getFilterParams() {
  const search = (document.getElementById("searchInput")?.value || "").trim();
  const minPrice = (document.getElementById("minPriceInput")?.value || "").trim();
  const maxPrice = (document.getElementById("maxPriceInput")?.value || "").trim();
  const inStock = document.getElementById("inStockOnly")?.checked || false;
  const sort = document.getElementById("sortSelect")?.value || "newest";
  return { search, minPrice, maxPrice, inStock, sort };
}

function clearFilters() {
  document.getElementById("searchInput").value = "";
  document.getElementById("minPriceInput").value = "";
  document.getElementById("maxPriceInput").value = "";
  document.getElementById("inStockOnly").checked = false;
  document.getElementById("sortSelect").value = "newest";
  selectedCategory = "All";
  renderCategories();
  loadProducts();
}

function isWishlisted(productId) {
  return Boolean(currentUser?.wishlist?.includes(String(productId)));
}

function productCardHtml(p) {
  const onSale = p.compareAtPrice && p.compareAtPrice > p.price;
  const pct = onSale ? Math.round(((p.compareAtPrice - p.price) / p.compareAtPrice) * 100) : 0;
  const saved = isWishlisted(p._id);
  const stockBadge = p.stock < 1
    ? '<span class="badge badge-out">Out of stock</span>'
    : (p.stock <= 5 ? `<span class="badge badge-low">Only ${p.stock} left</span>` : "");

  return `
    <article class="product-card">
      <div class="product-media" onclick="openProductDetail('${safe(p._id)}')">
        <img src="${safeImg(p.image)}" alt="${safe(p.name)}" onerror="this.src='${PLACEHOLDER_IMG}'">
        <div class="card-badges">
          ${onSale ? `<span class="badge badge-sale">-${pct}%</span>` : ""}
          ${stockBadge}
        </div>
        <button class="wish-btn ${saved ? "saved" : ""}" aria-label="${saved ? "Remove from wishlist" : "Add to wishlist"}" onclick="event.stopPropagation();toggleWishlist('${safe(p._id)}')">
          ${saved ? "♥" : "♡"}
        </button>
      </div>
      <div class="product-info">
        <div class="product-meta">
          <span>${safe(p.category)}</span>
          ${p.ratingCount > 0 ? `<span class="rating-pill">★ ${Number(p.ratingAvg).toFixed(1)} (${p.ratingCount})</span>` : `<span>${p.stock} in stock</span>`}
        </div>
        <h3 onclick="openProductDetail('${safe(p._id)}')">${safe(p.name)}</h3>
        <p class="product-desc">${safe(p.description || "Everyday essential curated by ShopSphere.")}</p>
        <div class="product-bottom">
          <div class="price-wrap">
            <span class="price">${money(p.price)}</span>
            ${onSale ? `<span class="compare-price">${money(p.compareAtPrice)}</span>` : ""}
          </div>
          <button class="add-btn" ${p.stock < 1 ? "disabled" : ""} onclick="addToCart('${safe(p._id)}')">
            ${p.stock < 1 ? "Sold out" : "+ Add"}
          </button>
        </div>
      </div>
    </article>`;
}

async function loadProducts() {
  const { search, minPrice, maxPrice, inStock, sort } = getFilterParams();
  const hasFilters = selectedCategory !== "All" || search || minPrice || maxPrice || inStock || sort !== "newest";
  document.getElementById("clearFiltersBtn")?.classList.toggle("hidden", !hasFilters);

  const qs = new URLSearchParams();
  if (selectedCategory !== "All") qs.set("category", selectedCategory);
  if (search) qs.set("search", search);
  if (minPrice) qs.set("minPrice", minPrice);
  if (maxPrice) qs.set("maxPrice", maxPrice);
  if (inStock) qs.set("inStock", "true");
  if (sort) qs.set("sort", sort);

  try {
    products = await request("/products?" + qs.toString());
    document.getElementById("resultSummary").textContent =
      `Showing ${products.length} product${products.length === 1 ? "" : "s"}${selectedCategory !== "All" ? ` in ${selectedCategory}` : ""}`;
    document.getElementById("productGrid").innerHTML = products.length
      ? products.map(productCardHtml).join("")
      : `<div class="empty"><h3>No matching products</h3><p>Try adjusting your search or clearing filters.</p><button class="primary-btn small-pad" onclick="clearFilters()">Reset filters</button></div>`;
  } catch (e) {
    document.getElementById("resultSummary").textContent = "Unable to load catalog";
    document.getElementById("productGrid").innerHTML =
      `<div class="empty"><h3>Connection issue</h3><p>${safe(e.message)}</p></div>`;
  }
}

// ==================== PRODUCT DETAIL & REVIEWS ====================
async function openProductDetail(id) {
  detailQty = 1;
  selectedReviewRating = 5;
  const modal = document.getElementById("productModal");
  const content = document.getElementById("productModalContent");
  modal.classList.remove("hidden");
  content.innerHTML = `<p class="muted" style="padding:24px 0">Loading product details…</p>`;

  try {
    const p = await request("/products/" + encodeURIComponent(id));
    renderProductDetail(p);
  } catch (e) {
    content.innerHTML = `<div class="empty"><p>${safe(e.message)}</p></div>`;
  }
}

function renderProductDetail(p) {
  currentDetailProduct = p;
  const onSale = p.compareAtPrice && p.compareAtPrice > p.price;
  const saved = isWishlisted(p._id);
  const reviews = p.reviews || [];
  const stockText = p.stock < 1 ? "Out of stock" : p.stock <= 5 ? `Low stock (${p.stock} remaining)` : `${p.stock} in stock`;
  const stockClass = p.stock < 1 ? "badge-out" : p.stock <= 5 ? "badge-low" : "status-Delivered";

  document.getElementById("productModalContent").innerHTML = `
    <div class="detail-grid">
      <div>
        <img class="detail-img" src="${safeImg(p.image)}" alt="${safe(p.name)}" onerror="this.src='${PLACEHOLDER_IMG}'">
      </div>
      <div>
        <span class="eyebrow">${safe(p.category)}</span>
        <h2 style="font-size:28px;margin-top:6px">${safe(p.name)}</h2>
        <div style="display:flex;align-items:center;gap:10px;margin-top:8px;flex-wrap:wrap">
          <span class="stars-display">${starsHtml(p.ratingAvg)}</span>
          <span class="small-text muted">${p.ratingCount ? `${Number(p.ratingAvg).toFixed(1)} · ${p.ratingCount} review${p.ratingCount === 1 ? "" : "s"}` : "No reviews yet"}</span>
          <span class="badge ${stockClass}">${stockText}</span>
        </div>
        <div class="detail-price-row">
          <span class="detail-price">${money(p.price)}</span>
          ${onSale ? `<span class="compare-price" style="font-size:16px">${money(p.compareAtPrice)}</span>` : ""}
        </div>
        <p class="muted" style="line-height:1.65">${safe(p.description || "Everyday essential curated by ShopSphere.")}</p>
        <div class="detail-actions">
          <div class="qty">
            <button type="button" onclick="adjustDetailQty(-1,${p.stock})">−</button>
            <span id="detailQtyVal">${detailQty}</span>
            <button type="button" onclick="adjustDetailQty(1,${p.stock})">+</button>
          </div>
          <button class="primary-btn" style="flex:1" ${p.stock < 1 ? "disabled" : ""} onclick="addDetailToCart()">
            ${p.stock < 1 ? "Out of stock" : "Add to bag"}
          </button>
          <button class="outline-btn" onclick="toggleWishlist('${safe(p._id)}', true)">${saved ? "♥ Saved" : "♡ Save"}</button>
        </div>
        <p class="small-text muted">🚚 Free delivery on orders ₹999+ · Easy cancellation while in Placed or Processing status.</p>
      </div>
    </div>

    <div class="reviews-section">
      <h3>Customer reviews (${reviews.length})</h3>
      ${currentUser ? `
        <form class="review-form" onsubmit="submitReview(event,'${safe(p._id)}')">
          <strong class="small-text">Write or update your review</strong>
          <div class="star-picker" id="starPicker">
            ${[1, 2, 3, 4, 5].map(n => `<button type="button" class="star-btn ${n <= selectedReviewRating ? "lit" : ""}" onclick="setReviewRating(${n})">★</button>`).join("")}
          </div>
          <div class="form-group">
            <textarea class="field" name="comment" rows="2" maxlength="600" placeholder="Share what you liked about this product…"></textarea>
          </div>
          <button class="primary-btn small-pad" type="submit">Post review</button>
        </form>
      ` : `<p class="small-text muted" style="margin-bottom:14px"><a href="#" class="auth-switch" onclick="event.preventDefault();closeProductModal();openAuth('login')">Log in</a> to leave a review.</p>`}

      ${reviews.length ? reviews.map(r => `
        <div class="review-card">
          <div class="review-head">
            <div>
              <strong>${safe(r.userName)}</strong>
              <span class="stars-display" style="margin-left:8px">${starsHtml(r.rating)}</span>
            </div>
            <div style="display:flex;align-items:center;gap:8px">
              <span class="muted small-text">${new Date(r.createdAt).toLocaleDateString()}</span>
              ${currentUser && (String(r.user) === String(currentUser.id) || currentUser.role === "admin")
                ? `<button class="small-btn danger" onclick="deleteReview('${safe(p._id)}','${safe(r._id)}')">Delete</button>`
                : ""}
            </div>
          </div>
          ${r.comment ? `<p style="margin:6px 0 0;font-size:13.5px;color:var(--ink-soft)">${safe(r.comment)}</p>` : ""}
        </div>
      `).join("") : `<p class="muted small-text">Be the first to review this product.</p>`}
    </div>
  `;
}

function adjustDetailQty(delta, maxStock) {
  if (maxStock < 1) return;
  detailQty = Math.max(1, Math.min(maxStock, detailQty + delta));
  const el = document.getElementById("detailQtyVal");
  if (el) el.textContent = detailQty;
}

function addDetailToCart() {
  const p = currentDetailProduct;
  if (!p) return;
  addToCartWithQty(p._id, detailQty, p.name, p.price, p.image, p.stock);
}

function setReviewRating(n) {
  selectedReviewRating = n;
  document.querySelectorAll("#starPicker .star-btn").forEach((btn, idx) => {
    btn.classList.toggle("lit", idx < n);
  });
}

async function submitReview(e, productId) {
  e.preventDefault();
  const comment = new FormData(e.target).get("comment") || "";
  try {
    await request(`/products/${productId}/reviews`, {
      method: "POST",
      body: JSON.stringify({ rating: selectedReviewRating, comment })
    });
    toast("Review saved!");
    const updated = await request("/products/" + productId);
    renderProductDetail(updated);
    loadProducts();
  } catch (err) {
    toast(err.message);
  }
}

async function deleteReview(productId, reviewId) {
  if (!confirm("Delete this review?")) return;
  try {
    await request(`/products/${productId}/reviews/${reviewId}`, { method: "DELETE" });
    toast("Review deleted.");
    const updated = await request("/products/" + productId);
    renderProductDetail(updated);
    loadProducts();
  } catch (err) {
    toast(err.message);
  }
}

function closeProductModal() {
  document.getElementById("productModal").classList.add("hidden");
}

// ==================== WISHLIST ====================
async function toggleWishlist(productId, refreshDetail = false) {
  if (!currentUser) {
    toast("Please log in to save items to your wishlist.");
    openAuth("login");
    return;
  }
  try {
    const res = await request(`/auth/wishlist/${productId}`, { method: "POST" });
    currentUser.wishlist = res.wishlist;
    saveUser(currentUser);
    toast(res.saved ? "Saved to wishlist." : "Removed from wishlist.");
    if (!document.getElementById("shopPage").classList.contains("hidden")) loadProducts();
    if (!document.getElementById("wishlistPage").classList.contains("hidden")) loadWishlist();
    if (refreshDetail) {
      const updated = await request("/products/" + productId);
      renderProductDetail(updated);
    }
  } catch (err) {
    toast(err.message);
  }
}

async function loadWishlist() {
  const el = document.getElementById("wishlistContent");
  if (!currentUser) {
    el.innerHTML = `<div class="empty"><h3>Sign in to view your wishlist</h3><p>Save your favorite finds and shop them anytime.</p><button class="primary-btn" onclick="openAuth('login')">Login / Register</button></div>`;
    return;
  }
  try {
    const items = await request("/auth/wishlist");
    el.innerHTML = items.length
      ? `<div class="product-grid">${items.map(productCardHtml).join("")}</div>`
      : `<div class="empty"><h3>Your wishlist is empty</h3><p>Tap the heart icon on any product to save it for later.</p><button class="primary-btn" onclick="showPage('shop')">Browse catalog</button></div>`;
  } catch (err) {
    el.innerHTML = `<div class="empty">${safe(err.message)}</div>`;
  }
}

// ==================== CART ====================
function addToCart(id) {
  const p = products.find(x => x._id === id);
  if (!p) {
    // Fallback if added from wishlist
    request("/products/" + encodeURIComponent(id)).then(prod => {
      addToCartWithQty(prod._id, 1, prod.name, prod.price, prod.image, prod.stock);
    }).catch(e => toast(e.message));
    return;
  }
  addToCartWithQty(p._id, 1, p.name, p.price, p.image, p.stock);
}

function addToCartWithQty(productId, qty, name, price, image, stock) {
  if (stock < 1) return toast("This product is out of stock.");
  const item = cart.find(x => x.productId === productId);
  if (item) {
    if (item.quantity + qty > stock) return toast(`Only ${stock} available in stock.`);
    item.quantity += qty;
    item.stock = stock;
    item.price = price;
  } else {
    cart.push({ productId, name, price, image, quantity: Math.min(qty, stock), stock });
  }
  appliedPromo = null;
  saveCart();
  toast(`${name} added to bag.`);
}

function changeQty(id, delta) {
  const item = cart.find(x => x.productId === id);
  if (!item) return;
  item.quantity += delta;
  if (item.quantity <= 0) cart = cart.filter(x => x.productId !== id);
  else if (item.quantity > item.stock) {
    item.quantity = item.stock;
    toast("Maximum available stock reached.");
  }
  appliedPromo = null;
  saveCart();
  renderCart();
}

function removeFromCart(id) {
  cart = cart.filter(x => x.productId !== id);
  appliedPromo = null;
  saveCart();
  renderCart();
}

function renderCart() {
  const el = document.getElementById("cartContent");
  if (!cart.length) {
    el.innerHTML = `<div class="empty"><h3>Your bag is empty</h3><p>Explore our collection and add your favorite essentials.</p><button class="primary-btn" onclick="showPage('shop')">Start shopping</button></div>`;
    return;
  }
  const { subtotal, discount, deliveryFee, total } = computeTotals();
  const remaining = Math.max(0, FREE_DELIVERY_THRESHOLD - (subtotal - discount));
  const pct = Math.min(100, Math.round(((subtotal - discount) / FREE_DELIVERY_THRESHOLD) * 100));

  el.innerHTML = `
    <div class="free-ship-bar">
      ${remaining === 0
        ? `<strong>You unlocked FREE delivery!</strong>`
        : `Add <strong>${money(remaining)}</strong> more for <strong>FREE delivery</strong>`}
      <div class="progress-track"><div class="progress-fill" style="width:${pct}%"></div></div>
    </div>
    <div class="cart-layout">
      <div class="panel">
        ${cart.map(x => `
          <div class="cart-row">
            <img src="${safeImg(x.image)}" alt="${safe(x.name)}" onerror="this.src='${PLACEHOLDER_IMG}'">
            <div>
              <strong>${safe(x.name)}</strong>
              <p class="muted small-text" style="margin:3px 0 0">${money(x.price)} each · ${x.stock} in stock</p>
            </div>
            <div class="qty">
              <button onclick="changeQty('${safe(x.productId)}',-1)">−</button>
              <span>${x.quantity}</span>
              <button onclick="changeQty('${safe(x.productId)}',1)">+</button>
            </div>
            <strong>${money(x.price * x.quantity)}</strong>
            <button class="icon-remove" aria-label="Remove item" onclick="removeFromCart('${safe(x.productId)}')">×</button>
          </div>
        `).join("")}
      </div>
      <div class="panel">
        <h3>Order summary</h3>
        <div class="summary-line"><span>Subtotal</span><strong>${money(subtotal)}</strong></div>
        ${discount ? `<div class="summary-line discount"><span>Promo (${safe(appliedPromo.code)})</span><span>−${money(discount)}</span></div>` : ""}
        <div class="summary-line"><span>Delivery</span><span>${deliveryFee === 0 ? "Free" : money(deliveryFee)}</span></div>
        <div class="summary-line total"><span>Total</span><span>${money(total)}</span></div>
        <p class="promo-hint">Have a promo code? Apply <strong>WELCOME10</strong> or <strong>SAVE200</strong> at checkout.</p>
        <button class="primary-btn full" style="margin-top:14px" onclick="showPage('checkout')">Proceed to checkout →</button>
      </div>
    </div>`;
}

// ==================== CHECKOUT ====================
function renderCheckout() {
  const el = document.getElementById("checkoutContent");
  if (!cart.length) {
    el.innerHTML = `<div class="empty"><h3>Your bag is empty</h3><p>Add something to your bag before checking out.</p><button class="primary-btn" onclick="showPage('shop')">Shop now</button></div>`;
    return;
  }
  if (!currentUser) {
    el.innerHTML = `<div class="empty"><h3>Login required</h3><p>Please log in or create an account to complete checkout.</p><button class="primary-btn" onclick="openAuth('login')">Login / Register</button></div>`;
    return;
  }
  const { subtotal, discount, deliveryFee, total } = computeTotals();
  const savedAddresses = currentUser.addresses || [];

  el.innerHTML = `
    <div class="checkout-layout">
      <form class="panel" id="checkoutForm" onsubmit="placeOrder(event)">
        <h3>Shipping details</h3>
        ${savedAddresses.length ? `
          <p class="small-text muted" style="margin:-4px 0 8px">Quick-fill from a saved address:</p>
          <div class="saved-addr-list">
            ${savedAddresses.map(a => `
              <button type="button" class="addr-chip" onclick="fillSavedAddress('${safe(a._id)}')">
                <strong>${safe(a.label)} · ${safe(a.name)}</strong>
                <small>${safe(a.address)}, ${safe(a.city)} ${safe(a.postalCode)}</small>
              </button>
            `).join("")}
          </div>
        ` : ""}
        <div class="form-grid">
          <div class="form-group"><label>Full name</label><input class="field" name="name" required value="${safe(currentUser.name)}"></div>
          <div class="form-group"><label>Phone</label><input class="field" name="phone" value="${safe(currentUser.phone || "")}" placeholder="+91 98765 43210"></div>
          <div class="form-group full"><label>Email</label><input class="field" type="email" name="email" required value="${safe(currentUser.email)}"></div>
          <div class="form-group full"><label>Street address</label><textarea class="field" name="address" required rows="2" placeholder="Flat, street, landmark"></textarea></div>
          <div class="form-group"><label>City</label><input class="field" name="city" required></div>
          <div class="form-group"><label>Postal code</label><input class="field" name="postalCode" required></div>
        </div>
        <label class="toggle-chip" style="margin:6px 0 18px">
          <input type="checkbox" name="saveAddress" id="saveAddressChk">
          <span>Save this address to my profile</span>
        </label>

        <h3>Payment method <span class="muted small-text" style="font-weight:400">(demo — no real charge)</span></h3>
        <div class="payment-options">
          <label class="pay-opt"><input type="radio" name="paymentMethod" value="UPI (Demo)" checked> UPI</label>
          <label class="pay-opt"><input type="radio" name="paymentMethod" value="Card (Demo)"> Card</label>
          <label class="pay-opt"><input type="radio" name="paymentMethod" value="Cash on Delivery"> Cash on Delivery</label>
        </div>

        <button class="primary-btn full" style="margin-top:20px" type="submit">Place order · ${money(total)}</button>
      </form>

      <div class="panel">
        <h3>Order summary</h3>
        ${cart.map(x => `<div class="summary-line"><span>${safe(x.name)} × ${x.quantity}</span><strong>${money(x.price * x.quantity)}</strong></div>`).join("")}

        <div class="promo-row">
          <input class="field" id="promoInput" placeholder="Promo code (e.g. WELCOME10)" value="${appliedPromo ? safe(appliedPromo.code) : ""}">
          <button type="button" class="outline-btn" onclick="applyPromo()">Apply</button>
        </div>
        ${appliedPromo ? `<div class="promo-tag">${safe(appliedPromo.code)} applied <button type="button" aria-label="Remove promo" onclick="removePromo()">×</button></div>` : `<p class="promo-hint">Try <strong>WELCOME10</strong> (10% off ₹500+) or <strong>SAVE200</strong> (₹200 off ₹1,500+)</p>`}

        <div style="margin-top:14px;border-top:1px solid var(--line);padding-top:10px">
          <div class="summary-line"><span>Subtotal</span><strong>${money(subtotal)}</strong></div>
          ${discount ? `<div class="summary-line discount"><span>Discount (${safe(appliedPromo.code)})</span><span>−${money(discount)}</span></div>` : ""}
          <div class="summary-line"><span>Delivery</span><span>${deliveryFee === 0 ? "Free" : money(deliveryFee)}</span></div>
          <div class="summary-line total"><span>Total</span><span>${money(total)}</span></div>
        </div>
      </div>
    </div>`;
}

function fillSavedAddress(addrId) {
  const addr = (currentUser?.addresses || []).find(a => String(a._id) === addrId);
  const form = document.getElementById("checkoutForm");
  if (!addr || !form) return;
  form.name.value = addr.name;
  form.phone.value = addr.phone || "";
  form.address.value = addr.address;
  form.city.value = addr.city;
  form.postalCode.value = addr.postalCode;
  toast(`Filled "${addr.label}" address.`);
}

async function applyPromo() {
  const code = (document.getElementById("promoInput")?.value || "").trim();
  if (!code) return toast("Enter a promo code first.");
  try {
    const res = await request("/promos/validate", {
      method: "POST",
      body: JSON.stringify({ code, subtotal: cartSubtotal() })
    });
    appliedPromo = res;
    toast(`Promo ${res.code} applied — you saved ${money(res.discount)}!`);
    renderCheckout();
  } catch (err) {
    appliedPromo = null;
    toast(err.message);
  }
}

function removePromo() {
  appliedPromo = null;
  renderCheckout();
}

async function placeOrder(e) {
  e.preventDefault();
  const fd = new FormData(e.target);
  const shipping = {
    name: fd.get("name"),
    email: fd.get("email"),
    phone: fd.get("phone"),
    address: fd.get("address"),
    city: fd.get("city"),
    postalCode: fd.get("postalCode")
  };
  const paymentMethod = fd.get("paymentMethod") || "UPI (Demo)";
  const shouldSaveAddr = Boolean(fd.get("saveAddress"));

  try {
    const order = await request("/orders", {
      method: "POST",
      body: JSON.stringify({
        shipping,
        paymentMethod,
        promoCode: appliedPromo?.code || "",
        items: cart.map(x => ({ productId: x.productId, quantity: x.quantity }))
      })
    });
    if (shouldSaveAddr && (currentUser.addresses?.length || 0) < 6) {
      const addrRes = await request("/auth/addresses", {
        method: "POST",
        body: JSON.stringify({ label: "Saved", ...shipping })
      }).catch(() => null);
      if (addrRes?.user) saveUser(addrRes.user);
    }
    cart = [];
    appliedPromo = null;
    saveCart();
    toast("Order placed successfully!");
    await loadOrders();
    showPage("orders");
    openInvoice(order);
  } catch (err) {
    toast(err.message);
  }
}

// ==================== ORDERS & INVOICE ====================
function orderTimelineHtml(status) {
  if (status === "Cancelled") {
    return `<p class="small-text" style="color:var(--red);font-weight:600;margin:10px 0 0">This order was cancelled and inventory has been restored.</p>`;
  }
  const steps = ["Placed", "Processing", "Shipped", "Delivered"];
  const idx = steps.indexOf(status);
  return `
    <div class="timeline">
      ${steps.map((s, i) => `
        <div class="timeline-step ${i <= idx ? "done" : ""}">
          <div class="timeline-dot">✓</div>
          ${s}
        </div>
      `).join("")}
    </div>`;
}

async function loadOrders() {
  const el = document.getElementById("ordersContent");
  if (!currentUser) {
    el.innerHTML = `<div class="empty"><h3>Please log in to view your orders</h3><p>Track deliveries, download invoices, or cancel recent orders.</p><button class="primary-btn" onclick="openAuth('login')">Login</button></div>`;
    return;
  }
  try {
    userOrdersCache = await request("/orders/my");
    el.innerHTML = userOrdersCache.length
      ? userOrdersCache.map(o => `
        <div class="order-card">
          <div class="order-top">
            <div>
              <strong style="font-size:16px">Order #${safe(String(o._id).slice(-8).toUpperCase())}</strong>
              <p class="muted small-text" style="margin:3px 0 0">${new Date(o.createdAt).toLocaleString()} · ${safe(o.paymentMethod || "UPI (Demo)")}</p>
            </div>
            <div style="text-align:right">
              <span class="status status-${safe(o.status)}">${safe(o.status)}</span>
              <div style="font:800 18px Manrope,sans-serif;margin-top:6px">${money(o.total)}</div>
            </div>
          </div>
          ${orderTimelineHtml(o.status)}
          <div class="order-items-mini">
            ${o.items.map(i => `<span class="order-item-pill">${safe(i.name)} × ${i.quantity} (${money(i.price * i.quantity)})</span>`).join("")}
          </div>
          ${o.promoCode ? `<p class="small-text" style="color:var(--green-dark);margin:4px 0">Promo <strong>${safe(o.promoCode)}</strong> saved ${money(o.discount)}</p>` : ""}
          <div class="order-actions">
            <button class="small-btn" onclick="openInvoiceById('${safe(o._id)}')">View Invoice / Receipt</button>
            ${["Placed", "Processing"].includes(o.status)
              ? `<button class="small-btn danger" onclick="cancelMyOrder('${safe(o._id)}')">Cancel order</button>`
              : ""}
          </div>
        </div>
      `).join("")
      : `<div class="empty"><h3>No orders yet</h3><p>When you place an order, you can track it and view your receipt here.</p><button class="primary-btn" onclick="showPage('shop')">Explore products</button></div>`;
  } catch (e) {
    el.innerHTML = `<div class="empty">${safe(e.message)}</div>`;
  }
}

async function cancelMyOrder(id) {
  if (!confirm("Cancel this order? Items will be returned to stock.")) return;
  try {
    await request(`/orders/${id}/cancel`, { method: "PATCH" });
    toast("Order cancelled and stock restored.");
    loadOrders();
  } catch (err) {
    toast(err.message);
  }
}

function openInvoiceById(id) {
  const order = userOrdersCache.find(o => o._id === id) || adminOrdersCache.find(o => o._id === id);
  if (order) openInvoice(order);
}

function openInvoice(o) {
  const subtotal = o.subtotal ?? o.items.reduce((s, i) => s + i.price * i.quantity, 0);
  document.getElementById("invoiceModal").classList.remove("hidden");
  document.getElementById("invoiceContent").innerHTML = `
    <div class="invoice-box">
      <div class="invoice-head">
        <div>
          <div class="brand"><span class="brand-mark">S</span> ShopSphere</div>
          <p class="muted small-text" style="margin:6px 0 0">Demo Tax Invoice / Order Receipt</p>
        </div>
        <div style="text-align:right">
          <strong>Order #${safe(String(o._id).slice(-8).toUpperCase())}</strong>
          <div class="muted small-text">${new Date(o.createdAt).toLocaleString()}</div>
          <div style="margin-top:5px"><span class="status status-${safe(o.status)}">${safe(o.status)}</span></div>
        </div>
      </div>

      <div class="invoice-meta">
        <div>
          <span class="eyebrow">SHIP TO</span>
          <p style="margin:6px 0 0">
            <strong>${safe(o.shipping?.name || o.user?.name || "Customer")}</strong><br>
            ${safe(o.shipping?.address || "")}<br>
            ${safe(o.shipping?.city || "")} ${safe(o.shipping?.postalCode || "")}<br>
            ${safe(o.shipping?.email || o.user?.email || "")}
            ${o.shipping?.phone ? `<br>${safe(o.shipping.phone)}` : ""}
          </p>
        </div>
        <div>
          <span class="eyebrow">PAYMENT</span>
          <p style="margin:6px 0 0">
            <strong>${safe(o.paymentMethod || "UPI (Demo)")}</strong><br>
            <span class="muted small-text">Demo order — no real money collected.</span>
          </p>
        </div>
      </div>

      <table>
        <thead><tr><th>Item</th><th>Qty</th><th>Unit price</th><th style="text-align:right">Amount</th></tr></thead>
        <tbody>
          ${o.items.map(i => `
            <tr>
              <td>${safe(i.name)}</td>
              <td>${i.quantity}</td>
              <td>${money(i.price)}</td>
              <td style="text-align:right">${money(i.price * i.quantity)}</td>
            </tr>
          `).join("")}
        </tbody>
      </table>

      <div style="max-width:280px;margin:16px 0 0 auto">
        <div class="summary-line"><span>Subtotal</span><span>${money(subtotal)}</span></div>
        ${o.discount ? `<div class="summary-line discount"><span>Promo (${safe(o.promoCode)})</span><span>−${money(o.discount)}</span></div>` : ""}
        <div class="summary-line"><span>Delivery</span><span>${(o.deliveryFee || 0) === 0 ? "Free" : money(o.deliveryFee)}</span></div>
        <div class="summary-line total"><span>Total</span><span>${money(o.total)}</span></div>
      </div>

      <div class="no-print" style="display:flex;gap:10px;justify-content:flex-end;margin-top:22px">
        <button class="outline-btn" onclick="closeInvoice()">Close</button>
        <button class="primary-btn small-pad" onclick="window.print()">Print / Save PDF</button>
      </div>
    </div>
  `;
}

function closeInvoice() {
  document.getElementById("invoiceModal").classList.add("hidden");
}

// ==================== PROFILE & ADDRESSES ====================
function renderProfile() {
  const el = document.getElementById("profileContent");
  if (!currentUser) {
    el.innerHTML = `<div class="empty"><h3>Please log in</h3><button class="primary-btn" onclick="openAuth('login')">Login</button></div>`;
    return;
  }
  const addrs = currentUser.addresses || [];
  el.innerHTML = `
    <div class="profile-grid">
      <form class="panel" onsubmit="updateProfile(event)">
        <h3>Account details</h3>
        <div class="form-group"><label>Full name</label><input class="field" name="name" required value="${safe(currentUser.name)}"></div>
        <div class="form-group"><label>Email</label><input class="field" value="${safe(currentUser.email)}" disabled></div>
        <div class="form-group"><label>Phone number</label><input class="field" name="phone" value="${safe(currentUser.phone || "")}" placeholder="+91 98765 43210"></div>
        <div class="form-group"><label>Role</label><input class="field" value="${safe(currentUser.role)}" disabled></div>
        <button class="primary-btn small-pad" type="submit">Save changes</button>
      </form>

      <div class="panel">
        <h3>Saved shipping addresses (${addrs.length}/6)</h3>
        ${addrs.length ? addrs.map(a => `
          <div class="address-card">
            <div>
              <strong>${safe(a.label)} — ${safe(a.name)}</strong>
              <p class="muted small-text" style="margin:4px 0 0">${safe(a.address)}, ${safe(a.city)} ${safe(a.postalCode)}${a.phone ? ` · ${safe(a.phone)}` : ""}</p>
            </div>
            <button class="small-btn danger" onclick="deleteAddress('${safe(a._id)}')">Delete</button>
          </div>
        `).join("") : `<p class="muted small-text" style="margin-bottom:16px">No saved addresses yet.</p>`}

        <h4 style="margin:18px 0 10px;font-size:15px">Add a new address</h4>
        <form onsubmit="addAddress(event)">
          <div class="form-grid">
            <div class="form-group"><label>Label</label><input class="field" name="label" placeholder="Home / Work" required></div>
            <div class="form-group"><label>Recipient name</label><input class="field" name="name" value="${safe(currentUser.name)}" required></div>
            <div class="form-group full"><label>Street address</label><input class="field" name="address" required></div>
            <div class="form-group"><label>City</label><input class="field" name="city" required></div>
            <div class="form-group"><label>Postal code</label><input class="field" name="postalCode" required></div>
            <div class="form-group full"><label>Phone</label><input class="field" name="phone" value="${safe(currentUser.phone || "")}"></div>
          </div>
          <button class="outline-btn" type="submit">+ Save address</button>
        </form>
      </div>
    </div>`;
}

async function updateProfile(e) {
  e.preventDefault();
  const data = Object.fromEntries(new FormData(e.target).entries());
  try {
    const res = await request("/auth/profile", { method: "PUT", body: JSON.stringify(data) });
    saveUser(res.user, res.token);
    toast("Profile updated.");
  } catch (err) {
    toast(err.message);
  }
}

async function addAddress(e) {
  e.preventDefault();
  const data = Object.fromEntries(new FormData(e.target).entries());
  try {
    const res = await request("/auth/addresses", { method: "POST", body: JSON.stringify(data) });
    saveUser(res.user);
    toast("Address saved.");
    renderProfile();
  } catch (err) {
    toast(err.message);
  }
}

async function deleteAddress(addrId) {
  try {
    const res = await request("/auth/addresses/" + addrId, { method: "DELETE" });
    saveUser(res.user);
    toast("Address removed.");
    renderProfile();
  } catch (err) {
    toast(err.message);
  }
}

// ==================== ADMIN DASHBOARD ====================
function switchAdminTab(tab) {
  activeAdminTab = tab;
  document.querySelectorAll("#adminTabs .tab").forEach(b => b.classList.toggle("active", b.dataset.tab === tab));
  loadAdmin();
}

async function loadAdmin() {
  const el = document.getElementById("adminContent");
  if (currentUser?.role !== "admin") {
    el.innerHTML = `<div class="empty"><h3>Admin access required</h3><p>Log in with your admin account to manage the store.</p></div>`;
    return;
  }
  try {
    if (activeAdminTab === "overview") {
      const [stats, orders] = await Promise.all([request("/admin/stats"), request("/orders")]);
      adminOrdersCache = orders;
      el.innerHTML = `
        <div class="stats">
          <div class="stat"><small>Products</small><strong>${stats.products}</strong></div>
          <div class="stat"><small>Total orders</small><strong>${stats.orders}</strong></div>
          <div class="stat"><small>Customers</small><strong>${stats.users}</strong></div>
          <div class="stat"><small>Revenue (excl. cancelled)</small><strong>${money(stats.revenue)}</strong></div>
          <div class="stat"><small>Pending orders</small><strong>${stats.pendingOrders}</strong></div>
          <div class="stat ${stats.lowStockCount > 0 ? "alert" : ""}">
            <small>Low stock alerts (≤ ${stats.lowStockThreshold})</small>
            <strong>${stats.lowStockCount}</strong>
          </div>
        </div>
        <div class="admin-grid">
          <div class="panel">
            <h3>Low stock alerts</h3>
            ${stats.lowStockProducts.length ? `
              <div class="alert-list">
                ${stats.lowStockProducts.map(p => `
                  <div class="alert-row">
                    <div><strong>${safe(p.name)}</strong><div class="muted small-text">${safe(p.category)} · ${p.stock} left</div></div>
                    <button class="small-btn good" onclick="quickRestock('${safe(p._id)}',${Number(p.stock) + 10})">+10 stock</button>
                  </div>
                `).join("")}
              </div>
            ` : `<p class="muted small-text">All products are well stocked!</p>`}
          </div>
          <div class="panel">
            <h3>Recent orders</h3>
            ${orders.length ? orders.slice(0, 6).map(o => `
              <div class="summary-line" style="border-bottom:1px solid #f0f2ec;padding:10px 0">
                <span><strong>#${safe(String(o._id).slice(-7).toUpperCase())}</strong> · ${safe(o.user?.name || o.shipping?.name || "Customer")}</span>
                <span style="display:flex;align-items:center;gap:8px">
                  <span class="status status-${safe(o.status)}">${safe(o.status)}</span>
                  <strong>${money(o.total)}</strong>
                </span>
              </div>
            `).join("") : `<p class="muted small-text">No orders yet.</p>`}
          </div>
        </div>`;
    } else if (activeAdminTab === "products") {
      adminProductsCache = await request("/products");
      el.innerHTML = `
        <div class="panel">
          <div class="toolbar-inline">
            <input class="field" id="adminProdSearch" style="max-width:300px" placeholder="Filter products…" oninput="filterAdminProducts()">
            <span class="muted small-text" id="adminProdCount">${adminProductsCache.length} products</span>
          </div>
          <div class="table-wrap">
            <table>
              <thead><tr><th>Product</th><th>Category</th><th>Price</th><th>Stock</th><th>Rating</th><th>Actions</th></tr></thead>
              <tbody id="adminProdTbody">${renderAdminProductRows(adminProductsCache)}</tbody>
            </table>
          </div>
        </div>`;
    } else if (activeAdminTab === "orders") {
      adminOrdersCache = await request("/orders");
      el.innerHTML = `
        <div class="panel">
          <div class="toolbar-inline">
            <input class="field" id="adminOrderSearch" style="max-width:280px" placeholder="Search ID, name or email…" oninput="filterAdminOrders()">
            <select class="sort-field" id="adminOrderStatus" onchange="filterAdminOrders()">
              <option value="">All statuses</option>
              ${["Placed", "Processing", "Shipped", "Delivered", "Cancelled"].map(s => `<option value="${s}">${s}</option>`).join("")}
            </select>
            <button class="outline-btn" onclick="exportOrdersCsv()">↓ Export CSV</button>
          </div>
          <div class="table-wrap">
            <table>
              <thead><tr><th>Order</th><th>Customer</th><th>Payment</th><th>Total</th><th>Status</th><th>Actions</th></tr></thead>
              <tbody id="adminOrderTbody">${renderAdminOrderRows(adminOrdersCache)}</tbody>
            </table>
          </div>
        </div>`;
    } else if (activeAdminTab === "promos") {
      const promos = await request("/promos");
      el.innerHTML = `
        <div class="admin-grid">
          <form class="panel" onsubmit="createPromo(event)">
            <h3>Create promo code</h3>
            <div class="form-grid">
              <div class="form-group"><label>Code</label><input class="field" name="code" required placeholder="FESTIVE15" style="text-transform:uppercase"></div>
              <div class="form-group"><label>Type</label><select class="field" name="type"><option value="percent">Percentage (%)</option><option value="fixed">Flat amount (₹)</option></select></div>
              <div class="form-group"><label>Value</label><input class="field" type="number" min="1" name="value" required placeholder="15"></div>
              <div class="form-group"><label>Min order (₹)</label><input class="field" type="number" min="0" name="minOrder" value="0"></div>
              <div class="form-group"><label>Max discount (₹, optional)</label><input class="field" type="number" min="0" name="maxDiscount" placeholder="500"></div>
              <div class="form-group"><label>Description</label><input class="field" name="description" placeholder="15% off sitewide"></div>
            </div>
            <button class="primary-btn small-pad" type="submit">Create promo</button>
          </form>
          <div class="panel">
            <h3>Active & saved promo codes</h3>
            ${promos.length ? `
              <div class="table-wrap">
                <table>
                  <thead><tr><th>Code</th><th>Offer</th><th>Min</th><th>Status</th><th>Actions</th></tr></thead>
                  <tbody>
                    ${promos.map(pr => `
                      <tr>
                        <td><strong>${safe(pr.code)}</strong></td>
                        <td>${pr.type === "percent" ? `${pr.value}%` : money(pr.value)}${pr.maxDiscount ? ` (max ${money(pr.maxDiscount)})` : ""}</td>
                        <td>${money(pr.minOrder)}</td>
                        <td><span class="status ${pr.active ? "status-Delivered" : "status-Cancelled"}">${pr.active ? "Active" : "Paused"}</span></td>
                        <td class="actions-cell">
                          <button class="small-btn" onclick="togglePromo('${safe(pr._id)}',${!pr.active})">${pr.active ? "Pause" : "Enable"}</button>
                          <button class="small-btn danger" onclick="deletePromo('${safe(pr._id)}')">Delete</button>
                        </td>
                      </tr>
                    `).join("")}
                  </tbody>
                </table>
              </div>
            ` : `<p class="muted small-text">No promo codes yet.</p>`}
          </div>
        </div>`;
    }
  } catch (e) {
    el.innerHTML = `<div class="empty">${safe(e.message)}</div>`;
  }
}

function renderAdminProductRows(list) {
  if (!list.length) return `<tr><td colspan="6" class="muted" style="text-align:center;padding:24px">No products found.</td></tr>`;
  return list.map(p => `
    <tr class="${p.stock <= 5 ? "low-stock-row" : ""}">
      <td>
        <div class="prod-cell">
          <img class="table-thumb" src="${safeImg(p.image)}" alt="" onerror="this.src='${PLACEHOLDER_IMG}'">
          <div>
            <strong>${safe(p.name)}</strong>
            ${p.stock <= 5 ? `<div class="small-text" style="color:var(--amber);font-weight:600">Low stock</div>` : ""}
          </div>
        </div>
      </td>
      <td>${safe(p.category)}</td>
      <td><strong>${money(p.price)}</strong>${p.compareAtPrice ? `<div class="compare-price">${money(p.compareAtPrice)}</div>` : ""}</td>
      <td>${p.stock}</td>
      <td>${p.ratingCount ? `★ ${Number(p.ratingAvg).toFixed(1)} (${p.ratingCount})` : "—"}</td>
      <td>
        <div class="actions-cell">
          <button class="small-btn" onclick="openProductEditor('${safe(p._id)}')">Edit</button>
          <button class="small-btn danger" onclick="deleteProduct('${safe(p._id)}')">Delete</button>
        </div>
      </td>
    </tr>
  `).join("");
}

function filterAdminProducts() {
  const q = (document.getElementById("adminProdSearch")?.value || "").toLowerCase();
  const list = adminProductsCache.filter(p =>
    p.name.toLowerCase().includes(q) || p.category.toLowerCase().includes(q)
  );
  document.getElementById("adminProdTbody").innerHTML = renderAdminProductRows(list);
  document.getElementById("adminProdCount").textContent = `${list.length} product${list.length === 1 ? "" : "s"}`;
}

function renderAdminOrderRows(list) {
  if (!list.length) return `<tr><td colspan="6" class="muted" style="text-align:center;padding:24px">No orders match your filters.</td></tr>`;
  return list.map(o => `
    <tr>
      <td><strong>#${safe(String(o._id).slice(-8).toUpperCase())}</strong><div class="muted small-text">${new Date(o.createdAt).toLocaleDateString()}</div></td>
      <td>${safe(o.shipping?.name || o.user?.name || "Customer")}<div class="muted small-text">${safe(o.shipping?.email || o.user?.email || "")}</div></td>
      <td class="small-text">${safe(o.paymentMethod || "UPI (Demo)")}</td>
      <td><strong>${money(o.total)}</strong>${o.promoCode ? `<div class="small-text" style="color:var(--green-dark)">${safe(o.promoCode)}</div>` : ""}</td>
      <td><span class="status status-${safe(o.status)}">${safe(o.status)}</span></td>
      <td>
        <div class="actions-cell">
          ${o.status === "Cancelled"
            ? `<span class="muted small-text">Restocked</span>`
            : `
              <select class="sort-field" style="padding:5px 7px;font-size:12.5px" id="status-${safe(o._id)}">
                ${["Placed", "Processing", "Shipped", "Delivered", "Cancelled"].map(s => `<option ${s === o.status ? "selected" : ""}>${s}</option>`).join("")}
              </select>
              <button class="small-btn good" onclick="updateStatus('${safe(o._id)}')">Save</button>
            `}
          <button class="small-btn" onclick="openInvoiceById('${safe(o._id)}')">Invoice</button>
        </div>
      </td>
    </tr>
  `).join("");
}

function filterAdminOrders() {
  const q = (document.getElementById("adminOrderSearch")?.value || "").toLowerCase();
  const status = document.getElementById("adminOrderStatus")?.value || "";
  const list = adminOrdersCache.filter(o => {
    const matchStatus = !status || o.status === status;
    const matchQ = !q ||
      String(o._id).toLowerCase().includes(q) ||
      (o.user?.name || "").toLowerCase().includes(q) ||
      (o.user?.email || "").toLowerCase().includes(q) ||
      (o.shipping?.name || "").toLowerCase().includes(q) ||
      (o.shipping?.email || "").toLowerCase().includes(q);
    return matchStatus && matchQ;
  });
  document.getElementById("adminOrderTbody").innerHTML = renderAdminOrderRows(list);
}

async function quickRestock(id, newStock) {
  try {
    await request("/products/" + id, { method: "PUT", body: JSON.stringify({ stock: newStock }) });
    toast("Stock updated.");
    loadAdmin();
    loadProducts();
  } catch (err) {
    toast(err.message);
  }
}

function openProductEditor(id = null) {
  editingProductId = id;
  const existing = id ? adminProductsCache.find(p => p._id === id) : null;
  document.getElementById("productEditorModal").classList.remove("hidden");
  document.getElementById("productEditorContent").innerHTML = `
    <span class="eyebrow">CATALOG</span>
    <h2 style="margin:6px 0 18px">${existing ? "Edit product" : "Add new product"}</h2>
    <form onsubmit="saveProductEditor(event)">
      <div class="form-grid">
        <div class="form-group full"><label>Product name</label><input class="field" name="name" required value="${safe(existing?.name || "")}"></div>
        <div class="form-group full"><label>Description</label><textarea class="field" name="description" rows="3">${safe(existing?.description || "")}</textarea></div>
        <div class="form-group"><label>Category</label><input class="field" name="category" required value="${safe(existing?.category || "")}" placeholder="Accessories, Electronics…"></div>
        <div class="form-group"><label>Stock</label><input class="field" type="number" min="0" name="stock" required value="${existing ? existing.stock : 10}"></div>
        <div class="form-group"><label>Price (₹)</label><input class="field" type="number" min="0" step="0.01" name="price" required value="${existing ? existing.price : ""}"></div>
        <div class="form-group"><label>Compare-at price (₹, optional)</label><input class="field" type="number" min="0" step="0.01" name="compareAtPrice" value="${existing?.compareAtPrice ?? ""}"></div>
        <div class="form-group full"><label>Image URL</label><input class="field" name="image" placeholder="https://…" value="${safe(existing?.image || "")}"></div>
      </div>
      <div style="display:flex;gap:10px;justify-content:flex-end;margin-top:16px">
        <button type="button" class="outline-btn" onclick="closeProductEditor()">Cancel</button>
        <button type="submit" class="primary-btn small-pad">${existing ? "Save changes" : "Add product"}</button>
      </div>
    </form>`;
}

function closeProductEditor() {
  document.getElementById("productEditorModal").classList.add("hidden");
  editingProductId = null;
}

async function saveProductEditor(e) {
  e.preventDefault();
  const data = Object.fromEntries(new FormData(e.target).entries());
  data.price = Number(data.price);
  data.stock = Number(data.stock);
  data.compareAtPrice = data.compareAtPrice === "" ? null : Number(data.compareAtPrice);
  try {
    if (editingProductId) {
      await request("/products/" + editingProductId, { method: "PUT", body: JSON.stringify(data) });
      toast("Product updated.");
    } else {
      await request("/products", { method: "POST", body: JSON.stringify(data) });
      toast("Product added.");
    }
    closeProductEditor();
    await loadCategories();
    if (!document.getElementById("adminPage").classList.contains("hidden")) loadAdmin();
    loadProducts();
  } catch (err) {
    toast(err.message);
  }
}

async function deleteProduct(id) {
  if (!confirm("Delete this product and its reviews?")) return;
  try {
    await request("/products/" + id, { method: "DELETE" });
    toast("Product deleted.");
    await loadCategories();
    loadAdmin();
    loadProducts();
  } catch (err) {
    toast(err.message);
  }
}

async function updateStatus(id) {
  const status = document.getElementById("status-" + id)?.value;
  if (!status) return;
  if (status === "Cancelled" && !confirm("Cancel this order and restore items to stock?")) return;
  try {
    await request(`/orders/${id}/status`, { method: "PATCH", body: JSON.stringify({ status }) });
    toast("Order status updated.");
    loadAdmin();
  } catch (err) {
    toast(err.message);
  }
}

async function createPromo(e) {
  e.preventDefault();
  const data = Object.fromEntries(new FormData(e.target).entries());
  try {
    await request("/promos", { method: "POST", body: JSON.stringify(data) });
    toast("Promo code created.");
    loadAdmin();
  } catch (err) {
    toast(err.message);
  }
}

async function togglePromo(id, active) {
  try {
    await request("/promos/" + id, { method: "PATCH", body: JSON.stringify({ active }) });
    toast(active ? "Promo enabled." : "Promo paused.");
    loadAdmin();
  } catch (err) {
    toast(err.message);
  }
}

async function deletePromo(id) {
  if (!confirm("Delete this promo code?")) return;
  try {
    await request("/promos/" + id, { method: "DELETE" });
    toast("Promo deleted.");
    loadAdmin();
  } catch (err) {
    toast(err.message);
  }
}

async function exportOrdersCsv() {
  try {
    const res = await fetch(API + "/admin/orders/export", { headers: { Authorization: "Bearer " + token } });
    if (!res.ok) throw new Error("Failed to export orders.");
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "shopsphere-orders.csv";
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
    toast("Exported shopsphere-orders.csv");
  } catch (err) {
    toast(err.message);
  }
}

// ==================== AUTH MODAL ====================
function openAuth(mode = "login") {
  document.getElementById("modal").classList.remove("hidden");
  renderAuth(mode);
}
function closeAuth() {
  document.getElementById("modal").classList.add("hidden");
}
function renderAuth(mode) {
  const register = mode === "register";
  document.getElementById("authContent").innerHTML = `
    <span class="eyebrow">WELCOME TO SHOPSPHERE</span>
    <h2 style="margin:6px 0 6px">${register ? "Create your account" : "Welcome back"}</h2>
    <p class="muted small-text" style="margin:0 0 18px">${register ? "Save favorites, track orders, and check out faster." : "Log in to manage your wishlist, orders, and profile."}</p>
    <form onsubmit="submitAuth(event,'${mode}')">
      ${register ? `<div class="form-group"><label>Full name</label><input class="field" name="name" required></div>` : ""}
      <div class="form-group"><label>Email</label><input class="field" type="email" name="email" required></div>
      <div class="form-group"><label>Password</label><input class="field" type="password" name="password" minlength="6" required></div>
      <button class="primary-btn full" type="submit" style="margin-top:6px">${register ? "Create account" : "Login"}</button>
    </form>
    <p class="small-text muted" style="margin:16px 0 0;text-align:center">
      ${register ? "Already have an account?" : "New to ShopSphere?"}
      <span class="auth-switch" onclick="renderAuth('${register ? "login" : "register"}')">${register ? "Login" : "Create account"}</span>
    </p>`;
}

async function submitAuth(e, mode) {
  e.preventDefault();
  const body = Object.fromEntries(new FormData(e.target).entries());
  try {
    const data = await request("/auth/" + mode, { method: "POST", body: JSON.stringify(body) });
    saveUser(data.user, data.token);
    closeAuth();
    toast("Welcome, " + currentUser.name + "!");
    if (currentUser.role === "admin") showPage("admin");
    else showPage("shop");
  } catch (err) {
    toast(err.message);
  }
}

function logout() {
  token = "";
  appliedPromo = null;
  localStorage.removeItem("ss_token");
  saveUser(null);
  toast("You have logged out.");
  showPage("shop");
}

// Keyboard Escape closes modals
document.addEventListener("keydown", e => {
  if (e.key === "Escape") {
    closeAuth();
    closeProductModal();
    closeProductEditor();
    closeInvoice();
  }
});

// Boot
(async function init() {
  updateHeader();
  await syncSession();
  await loadCategories();
  await loadProducts();
})();
