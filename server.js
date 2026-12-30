require("dotenv").config();
const express = require("express");
const mongoose = require("mongoose");
const cors = require("cors");
const path = require("path");
const fs = require("fs");
const os = require("os");
const bcrypt = require("bcryptjs");
const jwt = require("jsonwebtoken");

const app = express();
const PORT = Number(process.env.PORT) || 5000;
const JWT_SECRET = process.env.JWT_SECRET || "development_secret_change_me";
const FREE_DELIVERY_THRESHOLD = 999;
const DELIVERY_FEE = 79;
const LOW_STOCK_THRESHOLD = 5;
const ALLOWED_STATUSES = ["Placed", "Processing", "Shipped", "Delivered", "Cancelled"];
const ALLOWED_PAYMENT_METHODS = ["UPI (Demo)", "Card (Demo)", "Cash on Delivery"];

// Security headers
app.disable("x-powered-by");
app.use((req, res, next) => {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("X-Frame-Options", "DENY");
  res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
  res.setHeader("Permissions-Policy", "camera=(), microphone=(), geolocation=()");
  next();
});

app.use(cors());
app.use(express.json({ limit: "200kb" }));
app.use((err, req, res, next) => {
  if (err && err.type === "entity.parse.failed") {
    return res.status(400).json({ message: "Invalid JSON payload." });
  }
  next(err);
});
app.use(express.static(path.join(__dirname, "public")));

// Simple in-memory rate limiter for auth routes
const authAttempts = new Map();
function rateLimitAuth(req, res, next) {
  const key = req.ip || req.socket?.remoteAddress || "unknown";
  const now = Date.now();
  const windowMs = 60 * 1000;
  const max = 25;
  const list = (authAttempts.get(key) || []).filter(t => now - t < windowMs);
  if (list.length >= max) {
    return res.status(429).json({ message: "Too many attempts. Please wait a minute and try again." });
  }
  list.push(now);
  authAttempts.set(key, list);
  next();
}
setInterval(() => {
  const now = Date.now();
  for (const [key, list] of authAttempts.entries()) {
    const active = list.filter(t => now - t < 60 * 1000);
    if (active.length) authAttempts.set(key, active);
    else authAttempts.delete(key);
  }
}, 5 * 60 * 1000).unref();

// Helpers
const isObjectId = id => mongoose.Types.ObjectId.isValid(id);
const escapeRegex = str => String(str).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const cleanStr = (v, max = 500) => String(v ?? "").trim().slice(0, max);
const isValidEmail = email => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
const csvCell = v => {
  let s = String(v ?? "");
  if (/^[=+\-@\t\r]/.test(s)) s = "'" + s;
  return `"${s.replace(/"/g, '""')}"`;
};
const sanitizeUser = u => ({
  id: u._id,
  name: u.name,
  email: u.email,
  phone: u.phone || "",
  role: u.role,
  addresses: u.addresses || [],
  wishlist: (u.wishlist || []).map(id => String(id)),
  createdAt: u.createdAt
});

// Schemas
const addressSchema = new mongoose.Schema({
  label: { type: String, default: "Home", trim: true, maxlength: 40 },
  name: { type: String, required: true, trim: true, maxlength: 100 },
  phone: { type: String, default: "", trim: true, maxlength: 25 },
  address: { type: String, required: true, trim: true, maxlength: 300 },
  city: { type: String, required: true, trim: true, maxlength: 80 },
  postalCode: { type: String, required: true, trim: true, maxlength: 20 }
}, { _id: true });

const userSchema = new mongoose.Schema({
  name: { type: String, required: true, trim: true, maxlength: 100 },
  email: { type: String, required: true, unique: true, lowercase: true, trim: true, maxlength: 160 },
  phone: { type: String, default: "", trim: true, maxlength: 25 },
  password: { type: String, required: true },
  role: { type: String, enum: ["user", "admin"], default: "user" },
  addresses: { type: [addressSchema], default: [] },
  wishlist: [{ type: mongoose.Schema.Types.ObjectId, ref: "Product" }]
}, { timestamps: true });

const productSchema = new mongoose.Schema({
  name: { type: String, required: true, trim: true, maxlength: 140 },
  description: { type: String, default: "", trim: true, maxlength: 1200 },
  category: { type: String, default: "General", trim: true, maxlength: 60 },
  price: { type: Number, required: true, min: 0 },
  compareAtPrice: { type: Number, default: null, min: 0 },
  image: { type: String, default: "", trim: true, maxlength: 600 },
  stock: { type: Number, default: 0, min: 0 },
  ratingAvg: { type: Number, default: 0, min: 0, max: 5 },
  ratingCount: { type: Number, default: 0, min: 0 }
}, { timestamps: true });

const reviewSchema = new mongoose.Schema({
  product: { type: mongoose.Schema.Types.ObjectId, ref: "Product", required: true, index: true },
  user: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true },
  userName: { type: String, required: true, trim: true, maxlength: 100 },
  rating: { type: Number, required: true, min: 1, max: 5 },
  comment: { type: String, default: "", trim: true, maxlength: 600 }
}, { timestamps: true });
reviewSchema.index({ product: 1, user: 1 }, { unique: true });

const promoCodeSchema = new mongoose.Schema({
  code: { type: String, required: true, unique: true, uppercase: true, trim: true, maxlength: 30 },
  description: { type: String, default: "", trim: true, maxlength: 160 },
  type: { type: String, enum: ["percent", "fixed"], default: "percent" },
  value: { type: Number, required: true, min: 0 },
  minOrder: { type: Number, default: 0, min: 0 },
  maxDiscount: { type: Number, default: null, min: 0 },
  active: { type: Boolean, default: true },
  expiresAt: { type: Date, default: null }
}, { timestamps: true });

const orderSchema = new mongoose.Schema({
  user: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true },
  items: [{
    product: { type: mongoose.Schema.Types.ObjectId, ref: "Product" },
    name: String,
    price: Number,
    quantity: Number,
    image: String
  }],
  subtotal: { type: Number, required: true },
  discount: { type: Number, default: 0 },
  promoCode: { type: String, default: "" },
  deliveryFee: { type: Number, default: 0 },
  total: { type: Number, required: true },
  paymentMethod: { type: String, default: "UPI (Demo)" },
  shipping: {
    name: String,
    email: String,
    phone: String,
    address: String,
    city: String,
    postalCode: String
  },
  status: { type: String, enum: ALLOWED_STATUSES, default: "Placed" },
  statusHistory: [{
    status: String,
    at: { type: Date, default: Date.now },
    note: { type: String, default: "" }
  }]
}, { timestamps: true });

const User = mongoose.model("User", userSchema);
const Product = mongoose.model("Product", productSchema);
const Review = mongoose.model("Review", reviewSchema);
const PromoCode = mongoose.model("PromoCode", promoCodeSchema);
const Order = mongoose.model("Order", orderSchema);

// Auth helpers
function auth(req, res, next) {
  const header = req.headers.authorization || "";
  const token = header.startsWith("Bearer ") ? header.slice(7) : null;
  if (!token) return res.status(401).json({ message: "Please log in first." });
  try {
    req.user = jwt.verify(token, JWT_SECRET);
    next();
  } catch {
    return res.status(401).json({ message: "Session expired. Please log in again." });
  }
}
function adminOnly(req, res, next) {
  if (req.user.role !== "admin") return res.status(403).json({ message: "Admin access required." });
  next();
}
function makeToken(user) {
  return jwt.sign({ id: user._id, name: user.name, email: user.email, role: user.role }, JWT_SECRET, { expiresIn: "7d" });
}

async function recalcProductRating(productId) {
  const agg = await Review.aggregate([
    { $match: { product: new mongoose.Types.ObjectId(productId) } },
    { $group: { _id: null, avg: { $avg: "$rating" }, count: { $sum: 1 } } }
  ]);
  const ratingAvg = agg[0] ? Math.round(agg[0].avg * 10) / 10 : 0;
  const ratingCount = agg[0]?.count || 0;
  await Product.findByIdAndUpdate(productId, { ratingAvg, ratingCount });
  return { ratingAvg, ratingCount };
}

async function computePromo(codeInput, subtotal) {
  const code = cleanStr(codeInput, 30).toUpperCase();
  if (!code) return { promo: null, discount: 0, code: "" };
  const promo = await PromoCode.findOne({ code });
  if (!promo || !promo.active) throw new Error("Promo code is invalid or inactive.");
  if (promo.expiresAt && new Date(promo.expiresAt).getTime() < Date.now()) {
    throw new Error("This promo code has expired.");
  }
  if (subtotal < promo.minOrder) {
    throw new Error(`Minimum order of ₹${promo.minOrder.toLocaleString("en-IN")} required for ${promo.code}.`);
  }
  let discount = promo.type === "percent" ? (subtotal * promo.value) / 100 : promo.value;
  if (promo.maxDiscount !== null && promo.maxDiscount !== undefined) {
    discount = Math.min(discount, promo.maxDiscount);
  }
  discount = Math.round(Math.min(discount, subtotal));
  return { promo, discount, code: promo.code };
}

async function restoreOrderStock(order) {
  for (const item of order.items) {
    if (item.product && isObjectId(item.product)) {
      await Product.findByIdAndUpdate(item.product, { $inc: { stock: Math.max(0, Number(item.quantity) || 0) } });
    }
  }
}

function isValidImageUrl(url) {
  if (!url) return true;
  if (url.startsWith("/")) return true;
  try {
    const parsed = new URL(url);
    return parsed.protocol === "https:" || parsed.protocol === "http:";
  } catch {
    return false;
  }
}

function pickProductInput(body, partial = false) {
  const out = {};
  if (!partial || body.name !== undefined) {
    const name = cleanStr(body.name, 140);
    if (!name) throw new Error("Product name is required.");
    out.name = name;
  }
  if (!partial || body.description !== undefined) out.description = cleanStr(body.description, 1200);
  if (!partial || body.category !== undefined) out.category = cleanStr(body.category, 60) || "General";
  if (!partial || body.price !== undefined) {
    const price = Number(body.price);
    if (!Number.isFinite(price) || price < 0) throw new Error("Price must be a valid non-negative number.");
    out.price = Math.round(price * 100) / 100;
  }
  if (body.compareAtPrice !== undefined) {
    if (body.compareAtPrice === "" || body.compareAtPrice === null) {
      out.compareAtPrice = null;
    } else {
      const cap = Number(body.compareAtPrice);
      if (!Number.isFinite(cap) || cap < 0) throw new Error("Compare-at price must be a non-negative number.");
      out.compareAtPrice = Math.round(cap * 100) / 100;
    }
  }
  if (!partial || body.stock !== undefined) {
    const stock = Number(body.stock ?? 0);
    if (!Number.isInteger(stock) || stock < 0) throw new Error("Stock must be a non-negative whole number.");
    out.stock = stock;
  }
  if (!partial || body.image !== undefined) {
    const image = cleanStr(body.image, 600);
    if (!isValidImageUrl(image)) throw new Error("Image URL must start with http:// or https://.");
    out.image = image;
  }
  return out;
}

// ==================== AUTH & PROFILE ====================
app.post("/api/auth/register", rateLimitAuth, async (req, res) => {
  try {
    const name = cleanStr(req.body.name, 100);
    const email = cleanStr(req.body.email, 160).toLowerCase();
    const password = String(req.body.password || "");
    if (!name || !email || !password) return res.status(400).json({ message: "Name, email and password are required." });
    if (!isValidEmail(email)) return res.status(400).json({ message: "Please enter a valid email address." });
    if (password.length < 6) return res.status(400).json({ message: "Password must contain at least 6 characters." });
    if (await User.findOne({ email })) return res.status(409).json({ message: "An account with this email already exists." });
    const user = await User.create({ name, email, password: await bcrypt.hash(password, 10) });
    res.status(201).json({ token: makeToken(user), user: sanitizeUser(user) });
  } catch (err) {
    res.status(500).json({ message: "Could not create account." });
  }
});

app.post("/api/auth/login", rateLimitAuth, async (req, res) => {
  try {
    const email = cleanStr(req.body.email, 160).toLowerCase();
    const password = String(req.body.password || "");
    if (!email || !password) return res.status(400).json({ message: "Email and password are required." });
    const user = await User.findOne({ email });
    if (!user || !(await bcrypt.compare(password, user.password))) {
      return res.status(401).json({ message: "Invalid email or password." });
    }
    res.json({ token: makeToken(user), user: sanitizeUser(user) });
  } catch {
    res.status(500).json({ message: "Login failed." });
  }
});

app.get("/api/auth/me", auth, async (req, res) => {
  const user = await User.findById(req.user.id).select("-password");
  if (!user) return res.status(404).json({ message: "User not found." });
  res.json({ user: sanitizeUser(user) });
});

app.put("/api/auth/profile", auth, async (req, res) => {
  try {
    const name = cleanStr(req.body.name, 100);
    const phone = cleanStr(req.body.phone, 25);
    if (!name) return res.status(400).json({ message: "Name is required." });
    const user = await User.findByIdAndUpdate(
      req.user.id,
      { name, phone },
      { new: true, runValidators: true }
    ).select("-password");
    if (!user) return res.status(404).json({ message: "User not found." });
    res.json({ user: sanitizeUser(user), token: makeToken(user) });
  } catch {
    res.status(400).json({ message: "Could not update profile." });
  }
});

// Saved addresses
app.post("/api/auth/addresses", auth, async (req, res) => {
  try {
    const label = cleanStr(req.body.label, 40) || "Home";
    const name = cleanStr(req.body.name, 100);
    const phone = cleanStr(req.body.phone, 25);
    const address = cleanStr(req.body.address, 300);
    const city = cleanStr(req.body.city, 80);
    const postalCode = cleanStr(req.body.postalCode, 20);
    if (!name || !address || !city || !postalCode) {
      return res.status(400).json({ message: "Name, address, city and postal code are required." });
    }
    const user = await User.findById(req.user.id).select("-password");
    if (!user) return res.status(404).json({ message: "User not found." });
    if (user.addresses.length >= 6) {
      return res.status(400).json({ message: "You can save up to 6 addresses." });
    }
    user.addresses.push({ label, name, phone, address, city, postalCode });
    await user.save();
    res.status(201).json({ user: sanitizeUser(user) });
  } catch {
    res.status(400).json({ message: "Could not save address." });
  }
});

app.delete("/api/auth/addresses/:addrId", auth, async (req, res) => {
  if (!isObjectId(req.params.addrId)) return res.status(400).json({ message: "Invalid address ID." });
  const user = await User.findById(req.user.id).select("-password");
  if (!user) return res.status(404).json({ message: "User not found." });
  user.addresses = user.addresses.filter(a => String(a._id) !== req.params.addrId);
  await user.save();
  res.json({ user: sanitizeUser(user) });
});

// Wishlist
app.get("/api/auth/wishlist", auth, async (req, res) => {
  const user = await User.findById(req.user.id).populate("wishlist");
  if (!user) return res.status(404).json({ message: "User not found." });
  res.json(user.wishlist.filter(Boolean));
});

app.post("/api/auth/wishlist/:productId", auth, async (req, res) => {
  if (!isObjectId(req.params.productId)) return res.status(400).json({ message: "Invalid product ID." });
  const exists = await Product.exists({ _id: req.params.productId });
  if (!exists) return res.status(404).json({ message: "Product not found." });
  const user = await User.findById(req.user.id).select("-password");
  if (!user) return res.status(404).json({ message: "User not found." });
  const idx = user.wishlist.findIndex(id => String(id) === req.params.productId);
  let saved;
  if (idx >= 0) {
    user.wishlist.splice(idx, 1);
    saved = false;
  } else {
    user.wishlist.push(req.params.productId);
    saved = true;
  }
  await user.save();
  res.json({ saved, wishlist: user.wishlist.map(id => String(id)) });
});

// ==================== PRODUCTS & REVIEWS ====================
app.get("/api/products/categories", async (req, res) => {
  try {
    const categories = await Product.distinct("category");
    categories.sort((a, b) => a.localeCompare(b));
    res.json(["All", ...categories]);
  } catch {
    res.status(500).json({ message: "Could not load categories." });
  }
});

app.get("/api/products", async (req, res) => {
  try {
    const filter = {};
    if (req.query.category && req.query.category !== "All") {
      filter.category = cleanStr(req.query.category, 60);
    }
    if (req.query.search) {
      const rx = new RegExp(escapeRegex(cleanStr(req.query.search, 100)), "i");
      filter.$or = [{ name: rx }, { description: rx }, { category: rx }];
    }
    if (req.query.minPrice !== undefined && req.query.minPrice !== "") {
      const min = Number(req.query.minPrice);
      if (Number.isFinite(min) && min >= 0) filter.price = { ...(filter.price || {}), $gte: min };
    }
    if (req.query.maxPrice !== undefined && req.query.maxPrice !== "") {
      const max = Number(req.query.maxPrice);
      if (Number.isFinite(max) && max >= 0) filter.price = { ...(filter.price || {}), $lte: max };
    }
    if (req.query.inStock === "true") {
      filter.stock = { $gt: 0 };
    }
    const sortMap = {
      newest: { createdAt: -1 },
      price_asc: { price: 1 },
      price_desc: { price: -1 },
      rating: { ratingAvg: -1, ratingCount: -1 },
      name: { name: 1 }
    };
    const sort = sortMap[req.query.sort] || sortMap.newest;
    res.json(await Product.find(filter).sort(sort));
  } catch {
    res.status(500).json({ message: "Could not load products." });
  }
});

app.get("/api/products/:id", async (req, res) => {
  if (!isObjectId(req.params.id)) return res.status(400).json({ message: "Invalid product ID." });
  try {
    const product = await Product.findById(req.params.id);
    if (!product) return res.status(404).json({ message: "Product not found." });
    const reviews = await Review.find({ product: product._id }).sort({ createdAt: -1 });
    res.json({ ...product.toObject(), reviews });
  } catch {
    res.status(500).json({ message: "Could not load product details." });
  }
});

app.post("/api/products", auth, adminOnly, async (req, res) => {
  try {
    const input = pickProductInput(req.body, false);
    res.status(201).json(await Product.create(input));
  } catch (err) {
    res.status(400).json({ message: err.message || "Could not add product." });
  }
});

app.put("/api/products/:id", auth, adminOnly, async (req, res) => {
  if (!isObjectId(req.params.id)) return res.status(400).json({ message: "Invalid product ID." });
  try {
    const input = pickProductInput(req.body, true);
    const product = await Product.findByIdAndUpdate(req.params.id, input, { new: true, runValidators: true });
    if (!product) return res.status(404).json({ message: "Product not found." });
    res.json(product);
  } catch (err) {
    res.status(400).json({ message: err.message || "Could not update product." });
  }
});

app.delete("/api/products/:id", auth, adminOnly, async (req, res) => {
  if (!isObjectId(req.params.id)) return res.status(400).json({ message: "Invalid product ID." });
  const product = await Product.findByIdAndDelete(req.params.id);
  if (!product) return res.status(404).json({ message: "Product not found." });
  await Review.deleteMany({ product: product._id });
  await User.updateMany({}, { $pull: { wishlist: product._id } });
  res.json({ message: "Product deleted." });
});

// Reviews
app.post("/api/products/:id/reviews", auth, async (req, res) => {
  if (!isObjectId(req.params.id)) return res.status(400).json({ message: "Invalid product ID." });
  try {
    const product = await Product.findById(req.params.id);
    if (!product) return res.status(404).json({ message: "Product not found." });
    const rating = Number(req.body.rating);
    const comment = cleanStr(req.body.comment, 600);
    if (!Number.isInteger(rating) || rating < 1 || rating > 5) {
      return res.status(400).json({ message: "Rating must be a whole number between 1 and 5." });
    }
    const review = await Review.findOneAndUpdate(
      { product: product._id, user: req.user.id },
      { rating, comment, userName: req.user.name },
      { new: true, upsert: true, setDefaultsOnInsert: true }
    );
    const stats = await recalcProductRating(product._id);
    res.status(201).json({ review, ...stats });
  } catch {
    res.status(400).json({ message: "Could not save review." });
  }
});

app.delete("/api/products/:id/reviews/:reviewId", auth, async (req, res) => {
  if (!isObjectId(req.params.id) || !isObjectId(req.params.reviewId)) {
    return res.status(400).json({ message: "Invalid ID." });
  }
  const review = await Review.findById(req.params.reviewId);
  if (!review) return res.status(404).json({ message: "Review not found." });
  if (String(review.user) !== String(req.user.id) && req.user.role !== "admin") {
    return res.status(403).json({ message: "You cannot delete this review." });
  }
  await review.deleteOne();
  const stats = await recalcProductRating(req.params.id);
  res.json({ message: "Review deleted.", ...stats });
});

// ==================== PROMO CODES ====================
app.post("/api/promos/validate", auth, async (req, res) => {
  try {
    const subtotal = Number(req.body.subtotal);
    if (!Number.isFinite(subtotal) || subtotal < 0) {
      return res.status(400).json({ message: "Invalid subtotal." });
    }
    const { promo, discount, code } = await computePromo(req.body.code, subtotal);
    if (!promo) return res.status(400).json({ message: "Please enter a promo code." });
    const afterDiscount = Math.max(0, subtotal - discount);
    const deliveryFee = afterDiscount >= FREE_DELIVERY_THRESHOLD ? 0 : DELIVERY_FEE;
    res.json({
      code,
      description: promo.description,
      type: promo.type,
      value: promo.value,
      discount,
      deliveryFee,
      total: afterDiscount + deliveryFee
    });
  } catch (err) {
    res.status(400).json({ message: err.message });
  }
});

app.get("/api/promos", auth, adminOnly, async (req, res) => {
  res.json(await PromoCode.find().sort({ createdAt: -1 }));
});

app.post("/api/promos", auth, adminOnly, async (req, res) => {
  try {
    const code = cleanStr(req.body.code, 30).toUpperCase().replace(/[^A-Z0-9_-]/g, "");
    const type = req.body.type === "fixed" ? "fixed" : "percent";
    const value = Number(req.body.value);
    const minOrder = Math.max(0, Number(req.body.minOrder || 0));
    const maxDiscount = req.body.maxDiscount === "" || req.body.maxDiscount == null ? null : Math.max(0, Number(req.body.maxDiscount));
    const description = cleanStr(req.body.description, 160);
    if (!code || code.length < 3) return res.status(400).json({ message: "Promo code must be at least 3 alphanumeric characters." });
    if (!Number.isFinite(value) || value <= 0) return res.status(400).json({ message: "Discount value must be greater than 0." });
    if (type === "percent" && value > 90) return res.status(400).json({ message: "Percentage discount cannot exceed 90%." });
    const promo = await PromoCode.create({ code, description, type, value, minOrder, maxDiscount, active: true });
    res.status(201).json(promo);
  } catch (err) {
    if (err.code === 11000) return res.status(409).json({ message: "That promo code already exists." });
    res.status(400).json({ message: "Could not create promo code." });
  }
});

app.patch("/api/promos/:id", auth, adminOnly, async (req, res) => {
  if (!isObjectId(req.params.id)) return res.status(400).json({ message: "Invalid promo ID." });
  const promo = await PromoCode.findByIdAndUpdate(
    req.params.id,
    { active: Boolean(req.body.active) },
    { new: true }
  );
  if (!promo) return res.status(404).json({ message: "Promo code not found." });
  res.json(promo);
});

app.delete("/api/promos/:id", auth, adminOnly, async (req, res) => {
  if (!isObjectId(req.params.id)) return res.status(400).json({ message: "Invalid promo ID." });
  const promo = await PromoCode.findByIdAndDelete(req.params.id);
  if (!promo) return res.status(404).json({ message: "Promo code not found." });
  res.json({ message: "Promo code deleted." });
});

// ==================== ORDERS ====================
app.post("/api/orders", auth, async (req, res) => {
  const decremented = [];
  try {
    const { items, shipping, promoCode, paymentMethod } = req.body;
    const name = cleanStr(shipping?.name, 100);
    const email = cleanStr(shipping?.email, 160).toLowerCase();
    const phone = cleanStr(shipping?.phone, 25);
    const address = cleanStr(shipping?.address, 300);
    const city = cleanStr(shipping?.city, 80);
    const postalCode = cleanStr(shipping?.postalCode, 20);
    if (!Array.isArray(items) || !items.length || !name || !address || !email || !city || !postalCode) {
      return res.status(400).json({ message: "Cart items and complete shipping details are required." });
    }
    if (!isValidEmail(email)) return res.status(400).json({ message: "Please provide a valid shipping email." });
    const method = ALLOWED_PAYMENT_METHODS.includes(paymentMethod) ? paymentMethod : ALLOWED_PAYMENT_METHODS[0];

    // Deduplicate cart items by productId
    const merged = new Map();
    for (const item of items) {
      if (!isObjectId(item.productId)) return res.status(400).json({ message: "A cart item is invalid." });
      const quantity = Number(item.quantity);
      if (!Number.isInteger(quantity) || quantity < 1 || quantity > 99) {
        return res.status(400).json({ message: "Item quantity must be between 1 and 99." });
      }
      merged.set(item.productId, (merged.get(item.productId) || 0) + quantity);
    }

    const orderItems = [];
    let subtotal = 0;
    for (const [productId, quantity] of merged.entries()) {
      const updated = await Product.findOneAndUpdate(
        { _id: productId, stock: { $gte: quantity } },
        { $inc: { stock: -quantity } },
        { new: true }
      );
      if (!updated) {
        const existing = await Product.findById(productId);
        throw new Error(existing ? `${existing.name} does not have enough stock.` : "A product in your bag is no longer available.");
      }
      decremented.push({ productId, quantity });
      orderItems.push({ product: updated._id, name: updated.name, price: updated.price, quantity, image: updated.image });
      subtotal += updated.price * quantity;
    }

    subtotal = Math.round(subtotal * 100) / 100;
    const { discount, code } = await computePromo(promoCode, subtotal);
    const afterDiscount = Math.max(0, subtotal - discount);
    const deliveryFee = afterDiscount >= FREE_DELIVERY_THRESHOLD ? 0 : DELIVERY_FEE;
    const total = Math.round((afterDiscount + deliveryFee) * 100) / 100;

    const order = await Order.create({
      user: req.user.id,
      items: orderItems,
      subtotal,
      discount,
      promoCode: code,
      deliveryFee,
      total,
      paymentMethod: method,
      shipping: { name, email, phone, address, city, postalCode },
      status: "Placed",
      statusHistory: [{ status: "Placed", at: new Date(), note: "Order received." }]
    });
    res.status(201).json(order);
  } catch (err) {
    // Roll back stock decrements on failure
    for (const d of decremented) {
      await Product.findByIdAndUpdate(d.productId, { $inc: { stock: d.quantity } }).catch(() => {});
    }
    res.status(400).json({ message: err.message || "Could not place order." });
  }
});

app.get("/api/orders/my", auth, async (req, res) => {
  res.json(await Order.find({ user: req.user.id }).sort({ createdAt: -1 }));
});

app.patch("/api/orders/:id/cancel", auth, async (req, res) => {
  if (!isObjectId(req.params.id)) return res.status(400).json({ message: "Invalid order ID." });
  const order = await Order.findOne({ _id: req.params.id, user: req.user.id });
  if (!order) return res.status(404).json({ message: "Order not found." });
  if (!["Placed", "Processing"].includes(order.status)) {
    return res.status(400).json({ message: `Orders in "${order.status}" status cannot be cancelled.` });
  }
  order.status = "Cancelled";
  order.statusHistory.push({ status: "Cancelled", at: new Date(), note: "Cancelled by customer; items restocked." });
  await order.save();
  await restoreOrderStock(order);
  res.json(order);
});

app.get("/api/orders", auth, adminOnly, async (req, res) => {
  const filter = {};
  if (req.query.status && ALLOWED_STATUSES.includes(req.query.status)) {
    filter.status = req.query.status;
  }
  let orders = await Order.find(filter).populate("user", "name email").sort({ createdAt: -1 });
  const q = cleanStr(req.query.search, 100).toLowerCase();
  if (q) {
    orders = orders.filter(o =>
      String(o._id).toLowerCase().includes(q) ||
      (o.user?.name || "").toLowerCase().includes(q) ||
      (o.user?.email || "").toLowerCase().includes(q) ||
      (o.shipping?.name || "").toLowerCase().includes(q) ||
      (o.shipping?.email || "").toLowerCase().includes(q)
    );
  }
  res.json(orders);
});

app.patch("/api/orders/:id/status", auth, adminOnly, async (req, res) => {
  if (!isObjectId(req.params.id)) return res.status(400).json({ message: "Invalid order ID." });
  const nextStatus = req.body.status;
  if (!ALLOWED_STATUSES.includes(nextStatus)) return res.status(400).json({ message: "Invalid order status." });
  const order = await Order.findById(req.params.id);
  if (!order) return res.status(404).json({ message: "Order not found." });
  if (order.status === "Cancelled" && nextStatus !== "Cancelled") {
    return res.status(400).json({ message: "Cancelled orders cannot be reopened after inventory is restocked." });
  }
  if (order.status !== nextStatus) {
    const prev = order.status;
    order.status = nextStatus;
    const note = nextStatus === "Cancelled"
      ? "Cancelled by admin; items restocked."
      : `Status updated from ${prev} to ${nextStatus}.`;
    order.statusHistory.push({ status: nextStatus, at: new Date(), note });
    await order.save();
    if (nextStatus === "Cancelled") {
      await restoreOrderStock(order);
    }
  }
  res.json(order);
});

// ==================== ADMIN ANALYTICS & EXPORT ====================
app.get("/api/admin/stats", auth, adminOnly, async (req, res) => {
  const [products, orders, users, revenueAgg, pendingOrders, cancelledOrders, lowStockProducts] = await Promise.all([
    Product.countDocuments(),
    Order.countDocuments(),
    User.countDocuments({ role: "user" }),
    Order.aggregate([
      { $match: { status: { $ne: "Cancelled" } } },
      { $group: { _id: null, total: { $sum: "$total" }, discounts: { $sum: "$discount" } } }
    ]),
    Order.countDocuments({ status: { $in: ["Placed", "Processing"] } }),
    Order.countDocuments({ status: "Cancelled" }),
    Product.find({ stock: { $lte: LOW_STOCK_THRESHOLD } }).sort({ stock: 1 }).limit(12)
  ]);
  res.json({
    products,
    orders,
    users,
    revenue: revenueAgg[0]?.total || 0,
    discountsGiven: revenueAgg[0]?.discounts || 0,
    pendingOrders,
    cancelledOrders,
    lowStockThreshold: LOW_STOCK_THRESHOLD,
    lowStockCount: lowStockProducts.length,
    lowStockProducts
  });
});

app.get("/api/admin/orders/export", auth, adminOnly, async (req, res) => {
  const orders = await Order.find().populate("user", "name email").sort({ createdAt: -1 });
  const header = ["Order ID", "Date", "Customer Name", "Customer Email", "Status", "Payment", "Items", "Subtotal", "Promo", "Discount", "Delivery", "Total", "City", "Postal Code"];
  const rows = orders.map(o => [
    String(o._id),
    new Date(o.createdAt).toISOString(),
    o.shipping?.name || o.user?.name || "",
    o.shipping?.email || o.user?.email || "",
    o.status,
    o.paymentMethod || "",
    o.items.map(i => `${i.name} x${i.quantity}`).join("; "),
    o.subtotal ?? o.total,
    o.promoCode || "",
    o.discount || 0,
    o.deliveryFee || 0,
    o.total,
    o.shipping?.city || "",
    o.shipping?.postalCode || ""
  ]);
  const csv = [header, ...rows].map(r => r.map(csvCell).join(",")).join("\r\n");
  res.setHeader("Content-Type", "text/csv; charset=utf-8");
  res.setHeader("Content-Disposition", 'attachment; filename="shopsphere-orders.csv"');
  res.send(csv);
});

app.get("/api/health", (req, res) => {
  res.json({ ok: true, db: mongoose.connection.readyState === 1 ? "connected" : "disconnected", mode: memoryServer ? "embedded-persistent" : "external" });
});

app.get("*", (req, res) => res.sendFile(path.join(__dirname, "public", "index.html")));

// ==================== SEED ====================
async function seed() {
  if (!(await Product.countDocuments())) {
    await Product.insertMany([
      {
        name: "Minimal Backpack",
        category: "Accessories",
        description: "A lightweight water-resistant everyday backpack with a padded 15\" laptop sleeve and quick-access front pocket.",
        price: 1499,
        compareAtPrice: 1899,
        stock: 18,
        image: "https://images.unsplash.com/photo-1553062407-98eeb64c6a62?w=700"
      },
      {
        name: "Wireless Headphones",
        category: "Electronics",
        description: "Over-ear wireless headphones with balanced acoustic tuning, soft memory-foam cushions, and 30-hour battery life.",
        price: 2299,
        compareAtPrice: 2999,
        stock: 14,
        image: "https://images.unsplash.com/photo-1505740420928-5e560c06d30e?w=700"
      },
      {
        name: "Classic Wrist Watch",
        category: "Accessories",
        description: "Minimalist quartz wristwatch featuring brushed steel casing, scratch-resistant glass, and a supple leather strap.",
        price: 1899,
        stock: 4,
        image: "https://images.unsplash.com/photo-1523275335684-37898b6baf30?w=700"
      },
      {
        name: "Ceramic Coffee Mug",
        category: "Home",
        description: "Hand-glazed matte stoneware mug sized for generous morning pours. Dishwasher and microwave safe.",
        price: 399,
        stock: 30,
        image: "https://images.unsplash.com/photo-1517701604599-bb29b565090c?w=700"
      },
      {
        name: "Running Sneakers",
        category: "Fashion",
        description: "Breathable knit sneakers built with responsive foam cushioning for daily runs, errands, and long walks.",
        price: 2799,
        compareAtPrice: 3499,
        stock: 12,
        image: "https://images.unsplash.com/photo-1542291026-7eec264c27ff?w=700"
      },
      {
        name: "Desk Lamp",
        category: "Home",
        description: "Architectural matte desk lamp with adjustable swing arm and warm eye-care glow for focused workspaces.",
        price: 999,
        stock: 20,
        image: "https://images.unsplash.com/photo-1507473885765-e6ed057f782c?w=700"
      },
      {
        name: "Canvas Tote Bag",
        category: "Fashion",
        description: "Heavyweight organic cotton tote with reinforced gusseted straps and an interior zip pocket for keys and phone.",
        price: 649,
        stock: 25,
        image: "https://images.unsplash.com/photo-1544816155-12df9643f363?w=700"
      },
      {
        name: "Bluetooth Mini Speaker",
        category: "Electronics",
        description: "Pocket-sized portable speaker delivering crisp room-filling audio with 12-hour playtime and USB-C charging.",
        price: 1299,
        stock: 3,
        image: "https://images.unsplash.com/photo-1608043152269-423dbba4e7e1?w=700"
      }
    ]);
  }

  if (!(await PromoCode.countDocuments())) {
    await PromoCode.insertMany([
      { code: "WELCOME10", description: "10% off orders ₹500+ (up to ₹500 off)", type: "percent", value: 10, minOrder: 500, maxDiscount: 500, active: true },
      { code: "SAVE200", description: "Flat ₹200 off orders ₹1,500+", type: "fixed", value: 200, minOrder: 1500, maxDiscount: null, active: true }
    ]);
  }

  const email = (process.env.ADMIN_EMAIL || "admin@shopsphere.com").toLowerCase().trim();
  if (!(await User.findOne({ email }))) {
    await User.create({
      name: process.env.ADMIN_NAME || "ShopSphere Admin",
      email,
      password: await bcrypt.hash(process.env.ADMIN_PASSWORD || "Admin123!", 10),
      role: "admin"
    });
  }
}

// ==================== DATABASE & STARTUP ====================
let memoryServer = null;

async function connectDatabase() {
  const mongoUri = process.env.MONGO_URI || "mongodb://127.0.0.1:27017/shopsphere";
  try {
    await mongoose.connect(mongoUri, { serverSelectionTimeoutMS: 2500 });
    console.log("MongoDB connected");
  } catch (err) {
    console.warn(`Could not connect to ${mongoUri} (${err.message}).`);
    console.log("Starting persistent embedded MongoDB fallback...");
    const { MongoMemoryServer } = require("mongodb-memory-server-core");
    const cacheDir = path.join(os.homedir(), ".cache", "mongodb-binaries");
    const cachedBinary = path.join(cacheDir, "mongod-x64-win32-6.0.19.exe");
    const dataDir = path.resolve(__dirname, process.env.MONGO_DATA_DIR || ".mongodb-data");
    fs.mkdirSync(dataDir, { recursive: true });
    const binaryOpts = fs.existsSync(cachedBinary)
      ? { systemBinary: cachedBinary, version: "6.0.19" }
      : { version: "6.0.19", downloadDir: cacheDir };
    memoryServer = await MongoMemoryServer.create({
      binary: binaryOpts,
      instance: { dbPath: dataDir, storageEngine: "wiredTiger" }
    });
    await mongoose.connect(memoryServer.getUri("shopsphere"));
    console.log(`Embedded MongoDB connected (data persisted in ${dataDir}).`);
  }
}

async function shutdown() {
  await mongoose.disconnect().catch(() => {});
  if (memoryServer) await memoryServer.stop().catch(() => {});
  process.exit(0);
}

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);

connectDatabase()
  .then(async () => {
    await seed();
    app.listen(PORT, () => console.log(`ShopSphere running at http://localhost:${PORT}`));
  })
  .catch(err => {
    console.error("Server startup failed:", err.message);
    process.exit(1);
  });
