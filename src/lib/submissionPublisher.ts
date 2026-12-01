import ArticleModel from '@/models/Article';
import CitizenSubmissionModel, { ICitizenSubmission } from '@/models/CitizenSubmission';
import { cleanExcerpt } from '@/lib/textCleaners';

function buildUniqueSlug(headline: string, articleId: string): string {
  const base = headline
    .slice(0, 40)
    .replace(/[^a-zA-Z0-9\u0900-\u097F]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .toLowerCase();
  const suffix = articleId.slice(-6);
  return base ? `${base}-${suffix}` : articleId.toLowerCase();
}

/**
 * Ensures a single published Article document exists in MongoDB for an approved submission.
 * Reactivates any already-linked article and uses an atomic claim + upsert to avoid duplicates.
 */
export async function ensurePublishedArticleForSubmission(
  subDoc: ICitizenSubmission,
  timestamp: string
): Promise<string> {
  if (subDoc.publishedArticleId) {
    const existing = await ArticleModel.findOne({ id: subDoc.publishedArticleId }).exec();
    if (existing) {
      if (existing.status !== 'published') {
        existing.status = 'published';
        await existing.save();
      }
      return existing.id;
    }
  }

  const candidateArticleId = subDoc.publishedArticleId || `art-${subDoc.id}`;
  const claimed = await CitizenSubmissionModel.findOneAndUpdate(
    {
      id: subDoc.id,
      $or: [
        { publishedArticleId: { $exists: false } },
        { publishedArticleId: null },
        { publishedArticleId: '' },
      ],
    },
    { $set: { publishedArticleId: candidateArticleId } },
    { new: true }
  ).exec();

  const targetArticleId = claimed?.publishedArticleId || subDoc.publishedArticleId || candidateArticleId;
  const bodyText = subDoc.body || '';
  const slug = buildUniqueSlug(subDoc.headline || '', targetArticleId);

  const articleDoc = await ArticleModel.findOneAndUpdate(
    { id: targetArticleId },
    {
      $setOnInsert: {
        id: targetArticleId,
        slug,
        headline: subDoc.headline,
        subHeadline: subDoc.subHeadline || '',
        body: bodyText,
        excerpt: cleanExcerpt(bodyText, 150),
        category: subDoc.category || 'sultanpur',
        city: subDoc.city || 'सुल्तानपुर',
        language: subDoc.language || 'hi',
        coverImage:
          subDoc.media?.[0]?.url ||
          'https://images.unsplash.com/photo-1585829365295-ab7cd400c167?w=1000&auto=format&fit=crop&q=80',
        mediaGallery: subDoc.media,
        author: {
          id: subDoc.submittedBy?.id || 'citizen_user',
          name: `${subDoc.submittedBy?.name || 'नागरिक पत्रकार'} (सत्यापित ग्राउंड रिपोर्ट)`,
          role: 'citizen_journalist',
        },
        isBreaking: false,
        isTrending: true,
        isSponsored: false,
        publishedAt: timestamp,
        viewsCount: 1,
        likesCount: 0,
        commentsCount: 0,
        sharesCount: 0,
        tags: ['नागरिक पत्रकारिता', subDoc.city || 'सुल्तानपुर'],
        readingTimeMinutes: Math.max(1, Math.ceil(bodyText.length / 400)),
      },
      $set: {
        status: 'published',
      },
    },
    { upsert: true, new: true }
  ).exec();

  subDoc.publishedArticleId = articleDoc.id;
  await CitizenSubmissionModel.updateOne(
    { id: subDoc.id },
    { $set: { publishedArticleId: articleDoc.id } }
  ).exec();
  return articleDoc.id;
}
