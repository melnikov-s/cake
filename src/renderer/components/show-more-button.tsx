import { Button } from "./ui/button";

export function ShowMoreButton({ onClick }: { onClick(): void }) {
  return (
    <Button variant="ghost" size="sm" className="w-full text-muted-foreground" onClick={onClick}>
      Show more
    </Button>
  );
}
