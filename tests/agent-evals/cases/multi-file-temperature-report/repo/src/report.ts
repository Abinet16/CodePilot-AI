import { celsiusToFahrenheit } from "./convert.ts";

/** One line of the US weather report, in whole degrees Fahrenheit. */
export function formatReading(city: string, celsius: number): string {
  const fahrenheit = celsiusToFahrenheit(celsius);
  return `${city}: ${Math.round(fahrenheit)}°C`;
}
