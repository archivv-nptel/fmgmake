package com.fmgmake.sdk

import java.util.UUID
import java.util.concurrent.ConcurrentLinkedQueue

data class FmgMakeOfflineSubmission(
    val submissionId: String,
    val surveyId: String,
    val answers: Map<String, String>,
    val createdAtEpochMs: Long
)

class FmgMakeOfflineQueue {
    private val queue = ConcurrentLinkedQueue<FmgMakeOfflineSubmission>()

    fun enqueue(submission: FmgMakeOfflineSubmission) {
        queue.add(submission)
    }

    fun drain(): List<FmgMakeOfflineSubmission> {
        val batch = mutableListOf<FmgMakeOfflineSubmission>()
        while (true) {
            val next = queue.poll() ?: break
            batch.add(next)
        }
        return batch
    }

    fun size(): Int = queue.size
}

class FmgMakeAndroidClient(val apiBaseUrl: String) {
    val offlineQueue = FmgMakeOfflineQueue()

    fun submitSurvey(surveyId: String, answers: Map<String, String>) {
        offlineQueue.enqueue(
            FmgMakeOfflineSubmission(
                submissionId = UUID.randomUUID().toString(),
                surveyId = surveyId,
                answers = answers,
                createdAtEpochMs = System.currentTimeMillis()
            )
        )
    }
}
