import { IsString, IsIn, IsNotEmpty } from 'class-validator';

export class AdminActivateSubscriptionDto {
  @IsString()
  @IsNotEmpty()
  @IsIn(['parent', 'growth', 'pro'])
  planId: string;
}
