import Link from "next/link";
import { Button, ButtonGroup } from "react-bootstrap";

type ValidationBrand = "rusty_taco" | "dunn_brothers";

export default function DataValidationBrandSwitch({
  activeBrand,
}: {
  activeBrand: ValidationBrand;
}) {
  return (
    <ButtonGroup aria-label="Validation brand">
      <Link href="/admin/data-validation" passHref legacyBehavior>
        <Button
          as="a"
          variant={
            activeBrand === "rusty_taco" ? "primary" : "outline-secondary"
          }
          aria-current={activeBrand === "rusty_taco" ? "page" : undefined}
        >
          Rusty Taco
        </Button>
      </Link>
      <Link href="/admin/data-validation/dunn" passHref legacyBehavior>
        <Button
          as="a"
          variant={
            activeBrand === "dunn_brothers" ? "primary" : "outline-secondary"
          }
          aria-current={activeBrand === "dunn_brothers" ? "page" : undefined}
        >
          Dunn Brothers
        </Button>
      </Link>
    </ButtonGroup>
  );
}
