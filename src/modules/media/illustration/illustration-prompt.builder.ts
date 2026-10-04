import { Injectable } from '@nestjs/common';
import { Scene, StructuredPrompt } from './types/illustration.types.js';
import { CharacterBible } from '../character/character.types.js';

@Injectable()
export class IllustrationPromptBuilder {
  private static readonly MAX_PROMPT_CHARS = 1000;

  /**
   * Translates an extracted Scene into a highly structured prompt optimized
   * for image generation APIs (Cloudflare, Imagen, DALL-E).
   * Enforces 2D Storybook style, scene consistency, and UTF-8-aware prompt bounds.
   */
  buildPrompt(
    scene: Scene,
    characters: CharacterBible[] = [],
  ): StructuredPrompt {
    // Strictly isolate characters to those present on this page to prevent hallucination
    const activeBibles = characters.filter((c: any) => {
      const name = c.characterName || c.name || '';
      if (!name) return false;
      return scene.characters.some(
        (sc) => sc.toLowerCase() === name.toLowerCase()
      );
    });

    let charactersDesc = scene.characters.join(', ');
    if (activeBibles.length > 0) {
      charactersDesc = activeBibles
        .map(
          (c: any) => {
            const name = c.characterName || c.name;
            const role = (c.role || 'character').toLowerCase();
            const isPlant = ['bloom', 'plant', 'flower', 'tree', 'bush'].some(k => role.includes(k));
            
            if (isPlant) {
              return `${name} (object: ${c.role})`;
            }
            
            const traits = [];
            if (c.appearance?.hair && !c.appearance.hair.includes('distinctive')) traits.push(c.appearance.hair);
            if (c.appearance?.eyes && !c.appearance.eyes.includes('expressive')) traits.push(c.appearance.eyes);
            if (c.visualTraits?.proportions && !c.visualTraits.proportions.includes('friendly')) traits.push(c.visualTraits.proportions);
            
            const traitsStr = traits.length > 0 ? `: ${traits.join(', ')}` : '';
            return `${name} (${role})${traitsStr}`;
          },
        )
        .join('; ');
    } else if (characters.length > 0 && scene.characters.includes('Main Character')) {
      const primary: any = characters[0];
      const name = primary.characterName || primary.name;
      const role = (primary.role || 'main character').toLowerCase();
      
      const traits = [];
      if (primary.appearance?.hair && !primary.appearance.hair.includes('distinctive')) traits.push(primary.appearance.hair);
      if (primary.appearance?.eyes && !primary.appearance.eyes.includes('expressive')) traits.push(primary.appearance.eyes);
      
      const traitsStr = traits.length > 0 ? `: ${traits.join(', ')}` : '';
      charactersDesc = `${name} (${role})${traitsStr}`;
    }

    const action = scene.sceneDescription.replace(/\s+/g, ' ').trim();

    return {
      action,
      style: "Premium children's storybook, vibrant watercolor, whimsical",
      characters: charactersDesc,
      environment: scene.environment,
      lighting: 'Soft warm fairytale glow',
      emotion: scene.emotion,
      camera: 'Clear narrative composition',
    };
  }

  /**
   * Compiles the structured prompt into a single string with UTF-8-aware length protection.
   */
  compileToString(prompt: StructuredPrompt): string {
    const parts: string[] = [];
    if (prompt.action) parts.push(`Scene: ${prompt.action}`);
    parts.push(`Characters: ${prompt.characters}`);
    parts.push(`Setting: ${prompt.environment}`);
    parts.push(`Style: ${prompt.style}`);
    parts.push(`Lighting: ${prompt.lighting}`);
    parts.push(`Mood: ${prompt.emotion}`);
    parts.push(`Focus: ${prompt.camera}`);
    const negative = `NO text, NO watermarks, NO extra characters, NO speech bubbles.`;
    
    const finalPrompt = parts.join('. ') + '. ' + negative;
    
    // Validate final byte size
    const MAX_CLOUDFLARE_BYTES = 849;
    const byteSize = Buffer.byteLength(finalPrompt, 'utf8');
    
    if (byteSize > MAX_CLOUDFLARE_BYTES) {
      throw new Error(
        `Offline Validation Failure: Generated prompt exceeds Cloudflare limits. ` +
        `Total bytes: ${byteSize} (Max: ${MAX_CLOUDFLARE_BYTES}). ` +
        `Cannot silently truncate essential visual actions or identities.`
      );
    }
    
    return finalPrompt;
  }
}
