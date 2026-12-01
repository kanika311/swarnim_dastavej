import { NextRequest, NextResponse } from 'next/server';
import { connectToDatabase } from '@/lib/mongodb';
import CitizenSubmissionModel from '@/models/CitizenSubmission';
import { platformStore } from '@/lib/store';
import { INITIAL_SUBMISSIONS } from '@/lib/initialData';
import { ensurePublishedArticleForSubmission } from '@/lib/submissionPublisher';

export async function GET(request: NextRequest) {
  const { searchParams } = new URL(request.url);
  const status = searchParams.get('status');

  try {
    const conn = await connectToDatabase();
    if (conn) {
      const query: any = {};
      if (status && status !== 'all') {
        query.status = status;
      }
      const submissions = await CitizenSubmissionModel.find(query).sort({ createdAt: -1 }).lean().exec();
      if (submissions && submissions.length > 0) {
        return NextResponse.json({ success: true, source: 'mongodb', data: submissions });
      }
    }
  } catch (err: any) {
    console.warn('MongoDB submissions query error:', err?.message);
  }

  // Store fallback
  const data = platformStore.getSubmissions({ status: status || undefined });
  return NextResponse.json({ success: true, source: 'store', data });
}

export async function PUT(request: NextRequest) {
  try {
    const body = await request.json();
    const { id, action, comments, reviewerName = 'प्रधान संपादक' } = body;

    if (!id || !action) {
      return NextResponse.json(
        { success: false, error: 'Submisison ID और Action अनिवार्य हैं।' },
        { status: 400 }
      );
    }

    const timestamp = new Date().toISOString();
    let updatedSub: { publishedArticleId?: string } | null = null;
    let handledByDb = false;

    // Try MongoDB first
    try {
      const conn = await connectToDatabase();
      if (conn) {
        let subDoc = await CitizenSubmissionModel.findOne({ id }).exec();
        
        // If not in MongoDB, create it from memory store first
        if (!subDoc) {
          const memSub = platformStore.getSubmissionById(id);
          if (memSub) {
            subDoc = new CitizenSubmissionModel(memSub);
            await subDoc.save();
          }
        }

        if (subDoc) {
          handledByDb = true;
          subDoc.status = action === 'approve' ? 'approved' : action === 'reject' ? 'rejected' : 'sent_back';
          subDoc.editorComments = comments;
          subDoc.reviewedBy = reviewerName;
          subDoc.reviewedAt = timestamp;
          subDoc.updatedAt = timestamp;
          await subDoc.save();

          if (action === 'approve') {
            await ensurePublishedArticleForSubmission(subDoc, timestamp);
          }

          updatedSub = subDoc.toObject();
        }
      }
    } catch (dbErr: unknown) {
      console.warn('MongoDB review error, applying memory store:', dbErr instanceof Error ? dbErr.message : dbErr);
    }

    // Also update in-memory store for instant UI sync without creating a duplicate in-memory article
    const storeSub = platformStore.reviewSubmission(id, action, comments, reviewerName, {
      skipArticleCreation: handledByDb,
      articleId: updatedSub?.publishedArticleId,
    });

    return NextResponse.json({
      success: true,
      data: updatedSub || storeSub,
      message: action === 'approve' 
        ? 'खबर स्वीकृत कर ली गई है और मुख्य पृष्ठ पर प्रकाशित हो चुकी है!'
        : action === 'send_back'
        ? 'खबर संशोधन हेतु वापस भेज दी गई है।'
        : 'खबर अस्वीकृत कर दी गई है।'
    });
  } catch (err: any) {
    return NextResponse.json(
      { success: false, error: err?.message || 'समीक्षा कार्रवाई में त्रुटि हुई।' },
      { status: 500 }
    );
  }
}
