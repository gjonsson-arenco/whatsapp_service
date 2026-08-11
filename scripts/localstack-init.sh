#!/bin/bash
# LocalStack initialization script – creates required SQS queue
awslocal sqs create-queue --queue-name bot-processing-queue
