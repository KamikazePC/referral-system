export class RegisterResponseDto {
  userId: string;
  password: string;
  referrer: {
    id: string;
    email: string;
  } | null;
}
