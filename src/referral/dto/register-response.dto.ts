export class RegisterResponseDto {
  userId: string;
  apiKey: string;
  referrer: {
    id: string;
    email: string;
  } | null;
}
