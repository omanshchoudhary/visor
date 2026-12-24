export type Visor = {
    url: string;
    key: string;
};

export async function askVisor(visor: Visor, path: string): Promise<unknown> {
    const response = await fetch(`${visor.url}/api/read${path}`, {
        headers: { Authorization: `Bearer ${visor.key}` },
    });

    if (response.status === 401) {
        throw new Error("Visor rejected the read key. It may be wrong or revoked.");
    }
    if (!response.ok) {
        throw new Error(`Visor answered with status ${response.status}.`);
    }

    return response.json();
}
