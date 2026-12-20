import Foundation

public struct FmgMakeOfflineSubmission: Codable, Sendable {
    public let submissionId: String
    public let surveyId: String
    public let answers: [String: String]
    public let createdAtEpochMs: Int64

    public init(submissionId: String, surveyId: String, answers: [String: String], createdAtEpochMs: Int64) {
        self.submissionId = submissionId
        self.surveyId = surveyId
        self.answers = answers
        self.createdAtEpochMs = createdAtEpochMs
    }
}

public actor FmgMakeOfflineQueue {
    private var pending: [FmgMakeOfflineSubmission] = []

    public init() {}

    public func enqueue(_ submission: FmgMakeOfflineSubmission) {
        pending.append(submission)
    }

    public func drain() -> [FmgMakeOfflineSubmission] {
        let batch = pending
        pending.removeAll()
        return batch
    }

    public func count() -> Int {
        pending.count
    }
}

public final class FmgMakeClient: @unchecked Sendable {
    public let apiBaseUrl: URL
    public let offlineQueue = FmgMakeOfflineQueue()

    public init(apiBaseUrl: URL) {
        self.apiBaseUrl = apiBaseUrl
    }

    public func submitSurvey(surveyId: String, answers: [String: String]) async {
        let item = FmgMakeOfflineSubmission(
            submissionId: UUID().uuidString,
            surveyId: surveyId,
            answers: answers,
            createdAtEpochMs: Int64(Date().timeIntervalSince1970 * 1000)
        )
        await offlineQueue.enqueue(item)
    }
}
