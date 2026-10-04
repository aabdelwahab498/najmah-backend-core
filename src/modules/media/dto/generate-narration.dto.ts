import { IsOptional, IsString } from 'class-validator';

export class GenerateNarrationDto {
  @IsOptional()
  @IsString()
  character?: string;

  @IsOptional()
  @IsString()
  voice?: string;
}
