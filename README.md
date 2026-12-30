# ShopSphere – E-Commerce Web Application

A beginner-friendly full-stack online store built with **HTML, CSS, JavaScript, Node.js, Express and MongoDB**.

## Features

- User registration and login with hashed passwords
- JWT authentication and Admin/User role-based access
- Product catalog, category filtering and search
- Shopping cart with quantity controls
- Checkout and order creation (demo checkout; no real payment)
- User order history and order status tracking
- Admin dashboard with summary statistics
- Admin product creation/deletion and order status updates
- Responsive layout for desktop and mobile

## Requirements

- Node.js 18 or newer
- MongoDB Community Server running locally, or a MongoDB Atlas connection string
- VS Code (recommended)

## Setup

1. Extract the ZIP file and open the `shopsphere-ecommerce` folder in VS Code.
2. Open a terminal in that folder.
3. Install dependencies:

   ```bash
   npm install
   ```

4. Copy `.env.example` to a new file named `.env`.
5. Edit `.env` if required. For local MongoDB, the default URI works when MongoDB is running:

   ```env
   PORT=5000
   MONGO_URI=mongodb://127.0.0.1:27017/shopsphere
   JWT_SECRET=use_a_long_random_secret
   ADMIN_EMAIL=admin@shopsphere.com
   ADMIN_PASSWORD=Admin123!
   ```

6. Start the application:

   ```bash
   npm start
   ```

7. Open **http://localhost:5000** in your browser.

The server creates sample products and the initial admin account on first startup.

## Demo admin login

- Email: `admin@shopsphere.com`
- Password: `Admin123!`

Change these values in `.env` before using the application beyond local practice. Do not publish your `.env` file or share real credentials.

## User flow

1. Register a normal account using the Login button.
2. Browse products and add items to your bag.
3. Open the bag and proceed to checkout.
4. Enter shipping details and place the order.
5. Visit **My orders** to see order status.

## Admin flow

1. Log in using the demo admin account.
2. Open **Admin** in the navigation bar.
3. Add products, remove products and update order statuses.

## API overview

| Method | Endpoint | Access | Purpose |
|---|---|---|---|
| POST | `/api/auth/register` | Public | Register |
| POST | `/api/auth/login` | Public | Login |
| GET | `/api/auth/me` | Logged-in | Current user |
| GET | `/api/products` | Public | List/search products |
| GET | `/api/products/:id` | Public | Product details |
| POST | `/api/products` | Admin | Add product |
| PUT | `/api/products/:id` | Admin | Edit product |
| DELETE | `/api/products/:id` | Admin | Delete product |
| POST | `/api/orders` | Logged-in | Place order |
| GET | `/api/orders/my` | Logged-in | My orders |
| GET | `/api/orders` | Admin | All orders |
| PATCH | `/api/orders/:id/status` | Admin | Update order status |
| GET | `/api/admin/stats` | Admin | Dashboard statistics |

## Project structure

```text
shopsphere-ecommerce/
├── public/
│   ├── index.html
│   ├── styles.css
│   └── app.js
├── .env.example
├── .gitignore
├── package.json
├── server.js
└── README.md
```

## Notes

- This is an educational project. Checkout records orders but does not collect payment or integrate a payment gateway.
- Product images use external image URLs; an internet connection is needed for those images and Google Fonts.
- The demo admin account is created automatically if it does not already exist.
- For production, add stronger validation, rate limiting, secure cookie/token handling, image upload storage, payment gateway integration, automated tests and deployment configuration.
