export const MINIMUM_AGE = 18;

export interface Applicant {
  name: string;
  age: number;
  country: string;
}

const SUPPORTED_COUNTRIES = ["ET", "KE", "NG", "GH"];

/** An applicant may sign up from the minimum age, in a supported country. */
export function isEligible(applicant: Applicant): boolean {
  return applicant.age >= MINIMUM_AGE && SUPPORTED_COUNTRIES.includes(applicant.country);
}
