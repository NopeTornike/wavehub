import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { DataSource, Repository } from 'typeorm';
import { HOME_SECTION_KEYS, type AdminHomeCard, type AdminHomeLayout, type HomeSectionKey, type PublicHomeCard, type PublicHomeLayout } from '@wavehub/shared-types';
import { StorageService } from '../storage/storage.service';
import { HomeSection, HomeServiceCard } from './home-card.entity';
import { CreateHomeCardDto, HomeCardOrderDto, HomeSectionsDto, UpdateHomeCardDto } from './dto/home-cms.dto';

// Enough for two full rows on desktop; the home page lays any count out symmetrically.
export const MAX_HOME_CARDS = 12;

// Home page CMS (owner 2026-12-04) — see marketing/CLAUDE.md "Home page CMS".
@Injectable()
export class HomeCmsService {
  constructor(
    @InjectRepository(HomeServiceCard) private readonly cards: Repository<HomeServiceCard>,
    @InjectRepository(HomeSection) private readonly sections: Repository<HomeSection>,
    private readonly dataSource: DataSource,
    private readonly storage: StorageService,
  ) {}

  private toPublic(c: HomeServiceCard): PublicHomeCard {
    return { id: c.id, title: c.title, subtitle: c.subtitle, linkUrl: c.linkUrl, imageUrl: c.imageUrl, art: c.art, tone: c.tone, wide: c.wide, requiresFeature: c.requiresFeature };
  }

  private toAdmin(c: HomeServiceCard): AdminHomeCard {
    return { ...this.toPublic(c), visible: c.visible, sortOrder: c.sortOrder, updatedAt: c.updatedAt.toISOString() };
  }

  private ordered() {
    return this.cards.find({ order: { sortOrder: 'ASC', createdAt: 'ASC' } });
  }

  private async sectionStates(): Promise<Array<{ key: HomeSectionKey; visible: boolean }>> {
    const rows = await this.sections.find();
    const hidden = new Set(rows.filter((r) => !r.visible).map((r) => r.key));
    return HOME_SECTION_KEYS.map((key) => ({ key, visible: !hidden.has(key) }));
  }

  async publicLayout(): Promise<PublicHomeLayout> {
    const [cards, sections] = await Promise.all([this.cards.find({ where: { visible: true }, order: { sortOrder: 'ASC', createdAt: 'ASC' } }), this.sectionStates()]);
    return { cards: cards.map((c) => this.toPublic(c)), hiddenSections: sections.filter((s) => !s.visible).map((s) => s.key) };
  }

  async adminLayout(): Promise<AdminHomeLayout> {
    const [cards, sections] = await Promise.all([this.ordered(), this.sectionStates()]);
    return { cards: cards.map((c) => this.toAdmin(c)), sections };
  }

  async createCard(dto: CreateHomeCardDto): Promise<AdminHomeCard> {
    if ((await this.cards.count()) >= MAX_HOME_CARDS) throw new BadRequestException(`At most ${MAX_HOME_CARDS} home cards`);
    const last = await this.cards.createQueryBuilder('c').select('COALESCE(MAX(c.sortOrder), 0)', 'max').getRawOne<{ max: number }>();
    const card = await this.cards.save(
      this.cards.create({
        title: dto.title,
        subtitle: dto.subtitle ?? '',
        linkUrl: dto.linkUrl,
        tone: dto.tone ?? 'pink',
        wide: dto.wide ?? false,
        visible: dto.visible ?? true,
        requiresFeature: dto.requiresFeature ?? null,
        imageUrl: null,
        art: null,
        sortOrder: Number(last?.max ?? 0) + 10,
      }),
    );
    return this.toAdmin(card);
  }

  async updateCard(id: string, dto: UpdateHomeCardDto): Promise<AdminHomeCard> {
    const card = await this.cards.findOne({ where: { id } });
    if (!card) throw new NotFoundException('Home card not found');
    const patch: Partial<HomeServiceCard> = {};
    if (dto.title !== undefined) patch.title = dto.title;
    if (dto.subtitle !== undefined) patch.subtitle = dto.subtitle;
    if (dto.linkUrl !== undefined) patch.linkUrl = dto.linkUrl;
    if (dto.tone !== undefined) patch.tone = dto.tone;
    if (dto.wide !== undefined) patch.wide = dto.wide;
    if (dto.visible !== undefined) patch.visible = dto.visible;
    if (dto.requiresFeature !== undefined) patch.requiresFeature = dto.requiresFeature;
    if (Object.keys(patch).length > 0) await this.cards.update(id, patch);
    return this.toAdmin(await this.cards.findOneOrFail({ where: { id } }));
  }

  async setImage(id: string, file: { buffer: Buffer; originalname: string } | undefined): Promise<AdminHomeCard> {
    if (!file) throw new BadRequestException('No file uploaded');
    const card = await this.cards.findOne({ where: { id } });
    if (!card) throw new NotFoundException('Home card not found');
    // Byte-sniffed: only real images are stored (StorageService refuses anything else).
    const stored = await this.storage.save(file.buffer, file.originalname, 'image');
    await this.cards.update(id, { imageUrl: stored.url });
    await this.storage.remove(card.imageUrl);
    return this.toAdmin(await this.cards.findOneOrFail({ where: { id } }));
  }

  // Back to the tone's gradient (the Rewards card draws its chest again).
  async clearImage(id: string): Promise<AdminHomeCard> {
    const card = await this.cards.findOne({ where: { id } });
    if (!card) throw new NotFoundException('Home card not found');
    await this.cards.update(id, { imageUrl: null });
    await this.storage.remove(card.imageUrl);
    return this.toAdmin(await this.cards.findOneOrFail({ where: { id } }));
  }

  async deleteCard(id: string): Promise<{ title: string }> {
    const card = await this.cards.findOne({ where: { id } });
    if (!card) throw new NotFoundException('Home card not found');
    await this.cards.delete(id);
    await this.storage.remove(card.imageUrl);
    return { title: card.title };
  }

  // `ids` must be every card, each once, in the new order.
  async reorder(dto: HomeCardOrderDto): Promise<AdminHomeCard[]> {
    await this.dataSource.transaction(async (manager) => {
      const rows: Array<{ id: string }> = await manager.query(`SELECT "id" FROM "home_service_cards" FOR UPDATE`);
      const all = new Set(rows.map((r) => r.id));
      const given = new Set(dto.ids);
      if (given.size !== dto.ids.length || given.size !== all.size || dto.ids.some((id) => !all.has(id))) {
        throw new BadRequestException('Send every card once, in the new order');
      }
      for (const [i, id] of dto.ids.entries()) await manager.update(HomeServiceCard, id, { sortOrder: (i + 1) * 10 });
    });
    return (await this.ordered()).map((c) => this.toAdmin(c));
  }

  async setSections(dto: HomeSectionsDto): Promise<AdminHomeLayout['sections']> {
    const seen = new Set<string>();
    for (const s of dto.sections) {
      if (seen.has(s.key)) throw new BadRequestException('Each section once');
      seen.add(s.key);
    }
    await this.sections.upsert(
      dto.sections.map((s) => ({ key: s.key, visible: s.visible })),
      ['key'],
    );
    return this.sectionStates();
  }
}
