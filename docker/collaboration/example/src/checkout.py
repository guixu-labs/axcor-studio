"""Illustrative consumer of an interface owned by another project."""


def enqueue(client, order):
    return client.submit_task(order, priority="normal")
