import { Controller, Post, Get, Delete, Param, Body } from '@nestjs/common';
import { CurrentUser } from '../rbac/decorators/current-user.decorator.js';
import type { UserContext } from '../rbac/interfaces/user-context.interface.js';
import { AudioService } from './audio.service.js';
import { SynthesizeTtsDto } from './dto/synthesize-tts.dto.js';
import { GenerateNarrationDto } from './dto/generate-narration.dto.js';

@Controller('media')
export class AudioController {
  constructor(private readonly audioService: AudioService) {}

  @Post('stories/:storyId/audio')
  async generateNarration(
    @Param('storyId') storyId: string,
    @Body() dto: GenerateNarrationDto,
  ) {
    return this.audioService.generateNarration(storyId, dto);
  }

  @Get('stories/:storyId/audio')
  async getNarration(@Param('storyId') storyId: string) {
    return this.audioService.getNarration(storyId);
  }

  @Post('stories/:storyId/audio/retry')
  async retryNarration(
    @Param('storyId') storyId: string,
    @Body() dto: GenerateNarrationDto,
  ) {
    return this.audioService.retryNarration(storyId, dto);
  }

  @Delete('stories/:storyId/audio')
  async deleteNarration(@Param('storyId') storyId: string) {
    return this.audioService.deleteNarration(storyId);
  }

  @Post('tts')
  async synthesizeTts(
    @Body() dto: SynthesizeTtsDto,
    @CurrentUser() user: UserContext,
  ) {
    return this.audioService.synthesizeTts(dto.text, dto.language, dto.character, undefined, user.id);
  }
}
