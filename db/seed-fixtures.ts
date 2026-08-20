import { pick } from "../api/simulate";

/**
 * Fixture data for `npm run db:seed` **only**.
 *
 * This deliberately lives under `db/` rather than `api/`: the production
 * Shopify sync path must never be able to import fabricated orders. Real orders
 * come from `api/lib/shopify.ts` via `api/queries/shopifySync.ts`.
 */

const FIRST = [
  "Aisha", "Meera", "Kavya", "Riya", "Ananya", "Pooja", "Sneha", "Divya",
  "Nisha", "Farah", "Simran", "Lakshmi", "Priya", "Shreya", "Tanvi", "Zoya",
];
const LAST = [
  "Sharma", "Patel", "Khan", "Reddy", "Iyer", "Gupta", "Nair", "Singh",
  "Mehta", "Das", "Chauhan", "Kulkarni", "Joshi", "Agarwal", "Verma", "Rao",
];
const CITIES: Array<[string, string, string]> = [
  ["Mumbai", "Maharashtra", "400"],
  ["Delhi", "Delhi", "110"],
  ["Bengaluru", "Karnataka", "560"],
  ["Hyderabad", "Telangana", "500"],
  ["Chennai", "Tamil Nadu", "600"],
  ["Kolkata", "West Bengal", "700"],
  ["Pune", "Maharashtra", "411"],
  ["Jaipur", "Rajasthan", "302"],
  ["Lucknow", "Uttar Pradesh", "226"],
  ["Ahmedabad", "Gujarat", "380"],
  ["Surat", "Gujarat", "395"],
  ["Indore", "Madhya Pradesh", "452"],
];

export const PRODUCTS = [
  { name: "Anarkali Salwar Suit Set", sku: "SS-ANR", price: 2199 },
  { name: "Churidar Kameez with Dupatta", sku: "SS-CHU", price: 1599 },
  { name: "Patiala Salwar Suit", sku: "SS-PAT", price: 1349 },
  { name: "Straight Cut Cotton Suit", sku: "SS-STR", price: 999 },
  { name: "Sharara Embroidered Set", sku: "SS-SHA", price: 2899 },
  { name: "Palazzo Suit Set", sku: "SS-PAL", price: 1799 },
  { name: "Banarasi Silk Salwar Suit", sku: "SS-BAN", price: 3499 },
  { name: "Georgette Printed Suit", sku: "SS-GEO", price: 1449 },
  { name: "Velvet Festive Salwar Suit", sku: "SS-VEL", price: 3999 },
  { name: "Chikankari Lucknowi Suit", sku: "SS-CHK", price: 2499 },
];
const SIZES = ["S", "M", "L", "XL", "XXL"];
const COLORS = [
  "Maroon", "Teal", "Mustard", "Navy Blue", "Rose Pink",
  "Olive", "Ivory", "Wine", "Peach", "Emerald",
];

function rand(min: number, max: number) {
  return min + Math.floor(Math.random() * (max - min + 1));
}

export function randomPhone() {
  return `9${String(rand(100000000, 999999999))}`;
}

export type SeedOrder = {
  shopifyOrderId: string;
  orderNumber: string;
  customerName: string;
  customerPhone: string;
  customerEmail: string;
  address1: string;
  address2: string | null;
  city: string;
  state: string;
  pincode: string;
  country: string;
  paymentMethod: string;
  paymentStatus: "paid" | "pending" | "cod";
  totalAmount: number;
  items: Array<{
    productName: string;
    sku: string;
    size: string;
    color: string;
    quantity: number;
    price: number;
    imageUrl: string;
  }>;
};

/** Build one plausible demo order. Seed fixtures only — never a sync source. */
export function makeSeedOrder(orderNumber: string): SeedOrder {
  const customerName = `${pick(FIRST)} ${pick(LAST)}`;
  const [city, state, pinPrefix] = pick(CITIES);
  const cod = Math.random() < 0.35;
  const itemCount = Math.random() < 0.75 ? 1 : 2;
  const items = Array.from({ length: itemCount }, () => {
    const p = pick(PRODUCTS);
    const size = pick(SIZES);
    const color = pick(COLORS);
    const quantity = Math.random() < 0.85 ? 1 : 2;
    const sku = `${p.sku}-${size}-${color.slice(0, 3).toUpperCase()}`;
    return {
      productName: p.name,
      sku,
      size,
      color,
      quantity,
      price: p.price,
      imageUrl: `https://picsum.photos/seed/${sku}/160/160`,
    };
  });
  const totalAmount = items.reduce((s, i) => s + i.price * i.quantity, 0);
  return {
    shopifyOrderId: String(rand(5_000_000_000, 5_999_999_999)),
    orderNumber,
    customerName,
    customerPhone: randomPhone(),
    customerEmail: `${customerName.toLowerCase().replace(" ", ".")}@gmail.com`,
    address1: `${rand(1, 999)}, ${pick(["MG Road", "Gandhi Nagar", "Station Road", "Nehru Marg", "Park Street", "Shivaji Path"])}`,
    address2: Math.random() < 0.5 ? pick(["Near City Mall", "Opp. Bus Stand", "2nd Floor", "Ward 12"]) : null,
    city,
    state,
    pincode: `${pinPrefix}${String(rand(10, 99))}${rand(0, 9)}`,
    country: "India",
    paymentMethod: cod ? "cod" : pick(["upi", "card", "netbanking", "wallet"]),
    paymentStatus: cod ? "cod" : Math.random() < 0.92 ? "paid" : "pending",
    totalAmount,
    items,
  };
}
