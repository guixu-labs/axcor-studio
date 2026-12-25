FROM python:3.12-slim

WORKDIR /app
COPY remote/collaborator-agent-mock.py /app/collaborator-agent-mock.py

ENV COLLABORATOR_AGENT_PORT=8710
EXPOSE 8710
ENTRYPOINT ["python", "/app/collaborator-agent-mock.py"]
