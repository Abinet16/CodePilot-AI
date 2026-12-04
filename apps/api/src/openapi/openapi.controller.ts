import { Controller, Get } from "@nestjs/common";
import { buildOpenApiDocument } from "./document";

/** Serves the generated OpenAPI document. Public: it describes the API and contains no data. */
@Controller()
export class OpenApiController {
  private document: Record<string, unknown> | undefined;

  @Get("openapi.json")
  get(): Record<string, unknown> {
    this.document ??= buildOpenApiDocument();
    return this.document;
  }
}
