import { Label } from "@visorhq/ui";

export function RoutesPage() {
    return (
        <section className="flex flex-col gap-3">
            <Label>Routes</Label>
            <p className="text-sm text-fg-2">
                Pick an organization and a project to see its routes.
            </p>
        </section>
    );
}
