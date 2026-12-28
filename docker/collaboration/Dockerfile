ARG BASE_IMAGE=registry.access.redhat.com/ubi9/python-312-minimal@sha256:cefb10a01046bcbe82749dac7ec0a3ec94e6795a046ef92b32d5348b804cd5c7
FROM ${BASE_IMAGE}
WORKDIR /app
COPY remote/collaboration_agent.py /app/collaboration_agent.py
COPY remote/collaboration_identity.py remote/collaboration_server.py remote/collaboration_queue.py /app/
COPY remote/collaboration_dialogue.py /app/
USER 1001:1001
ENV COLLABORATOR_BIND=0.0.0.0
EXPOSE 8710
ENTRYPOINT ["python3", "-IB", "/app/collaboration_agent.py"]
