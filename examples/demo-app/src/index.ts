import express, { type Request, type Response } from "express";
import { visor } from "@visorhq/node";

type Product = { id: string; name: string; price: number; category: string };
type Order = { id: string; items: CartItem[]; total: number; createdAt: string };
type CartItem = { productId: string; quantity: number };

const products: Product[] = [
    { id: "mug-01", name: "Stoneware Coffee Mug", price: 18, category: "Home" },
    { id: "tote-02", name: "Everyday Canvas Tote", price: 24, category: "Accessories" },
    { id: "lamp-03", name: "Desk Lamp", price: 68, category: "Home" },
    { id: "notebook-04", name: "Linen Notebook", price: 14, category: "Stationery" },
    { id: "bottle-05", name: "Insulated Bottle", price: 32, category: "Outdoors" },
];

const orders = new Map<string, Order>();
const app = express();
const port = Number(process.env.PORT ?? 4000);
const MAX_ORDERS = 1000;

app.use(express.json());

if (process.env.VISOR_URL && process.env.VISOR_KEY) {
    app.use(
        visor({
            url: process.env.VISOR_URL,
            key: process.env.VISOR_KEY,
            onError: (error) => process.stderr.write(`Visor transport error: ${error.message}\n`),
        }),
    );
}

function delay(minMs: number, maxMs = minMs): Promise<void> {
    const duration = minMs + Math.random() * (maxMs - minMs);
    return new Promise((resolve) => setTimeout(resolve, duration));
}

function randomId(): string {
    return Math.random().toString(36).slice(2, 10);
}

function cartItems(body: unknown): CartItem[] {
    if (
        typeof body !== "object" ||
        body === null ||
        !("items" in body) ||
        !Array.isArray(body.items)
    ) {
        return [];
    }
    return (body.items as unknown[]).filter(
        (item): item is CartItem =>
            typeof item === "object" &&
            item !== null &&
            "productId" in item &&
            "quantity" in item &&
            typeof item.productId === "string" &&
            products.some((product) => product.id === item.productId) &&
            Number.isInteger(item.quantity) &&
            (item.quantity as number) > 0,
    );
}

app.get("/products", async (_request: Request, response: Response) => {
    await delay(35, 150);
    response.json({ products });
});

app.get("/products/:id", async (request: Request, response: Response) => {
    await delay(30, 120);
    const id = request.params.id;
    const product = typeof id === "string" ? products.find((item) => item.id === id) : undefined;
    if (!product) {
        response.status(404).json({ error: "Product not found" });
        return;
    }
    response.json({ product });
});

app.post("/cart", async (request: Request, response: Response) => {
    await delay(60, 220);
    response.status(201).json({ cartId: randomId(), items: cartItems(request.body) });
});

app.post("/checkout", async (request: Request, response: Response) => {
    await delay(400, 900);
    if (Math.random() < 0.03) {
        response.status(500).json({ error: "Payment provider temporarily unavailable" });
        return;
    }

    const items = cartItems(request.body);
    const total = items.reduce((sum, item) => {
        const product = products.find((candidate) => candidate.id === item.productId);
        return sum + (product?.price ?? 0) * item.quantity;
    }, 0);
    const order: Order = { id: randomId(), items, total, createdAt: new Date().toISOString() };
    orders.set(order.id, order);
    if (orders.size > MAX_ORDERS) {
        const oldest = orders.keys().next().value;
        if (oldest !== undefined) orders.delete(oldest);
    }
    response.status(201).json({ order });
});

app.get("/orders/:id", async (request: Request, response: Response) => {
    await delay(40, 180);
    const id = request.params.id;
    const order = typeof id === "string" ? orders.get(id) : undefined;
    if (!order) {
        response.status(404).json({ error: "Order not found" });
        return;
    }
    response.json({ order });
});

app.get("/health", (_request: Request, response: Response) => {
    response.json({ status: "ok" });
});

app.get("/reports/daily", async (_request: Request, response: Response) => {
    await delay(300, 2000);
    response.json({ date: new Date().toISOString().slice(0, 10), orderCount: orders.size });
});

app.listen(port, () => {
    process.stdout.write(`Demo shop listening on http://localhost:${port}\n`);
});
