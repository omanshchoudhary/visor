const appUrl = process.env.APP_URL ?? "http://127.0.0.1:4000";
const MAX_ORDER_IDS = 200;
const productIds = ["mug-01", "tote-02", "lamp-03", "notebook-04", "bottle-05"];
const orderIds: string[] = [];

function readRate(args: string[]): number {
    const index = args.indexOf("--rate");
    if (index < 0) return 5;
    const rate = Number(args[index + 1]);
    if (!Number.isFinite(rate) || rate <= 0) throw new Error("--rate must be a positive number");
    return rate;
}

function choose<T>(items: T[]): T {
    return items[Math.floor(Math.random() * items.length)] as T;
}

async function request(path: string, method = "GET", body?: unknown): Promise<void> {
    try {
        const response = await fetch(`${appUrl}${path}`, {
            method,
            headers: body ? { "content-type": "application/json" } : undefined,
            body: body ? JSON.stringify(body) : undefined,
        });
        if (path === "/checkout" && response.ok) {
            const result = (await response.json()) as { order?: { id: string } };
            if (result.order?.id) {
                orderIds.push(result.order.id);
                if (orderIds.length > MAX_ORDER_IDS) orderIds.shift();
            }
        }
    } catch (error) {
        process.stderr.write(
            `Request failed: ${error instanceof Error ? error.message : String(error)}\n`,
        );
    }
}

async function sendOne(): Promise<void> {
    const choice = Math.random();
    if (choice < 0.42) return request("/products");
    if (choice < 0.68) {
        const id = Math.random() < 0.08 ? "unknown-product" : choose(productIds);
        return request(`/products/${id}`);
    }
    if (choice < 0.79) return request("/health");
    if (choice < 0.87) return request("/reports/daily");
    if (choice < 0.93) {
        return request("/cart", "POST", {
            items: [{ productId: choose(productIds), quantity: 1 + Math.floor(Math.random() * 3) }],
        });
    }
    if (choice < 0.98) {
        return request("/checkout", "POST", {
            items: [{ productId: choose(productIds), quantity: 1 + Math.floor(Math.random() * 2) }],
        });
    }
    const id = orderIds.length > 0 ? choose(orderIds) : "unknown-order";
    return request(`/orders/${id}`);
}

const rate = readRate(process.argv.slice(2));
const intervalMs = 1000 / rate;
process.stdout.write(
    `Sending about ${rate} requests per second to ${appUrl}. Press Ctrl+C to stop.\n`,
);
setInterval(() => void sendOne(), intervalMs);
