import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { EstadoReserva } from '../common/enums/estado-reserva.enum';
import { Rol } from '../common/enums/rol.enum';
import type { AuthenticatedUser } from '../common/decorators/current-user.decorator';
import { EventosService } from '../eventos/eventos.service';
import { Evento } from '../eventos/entities/evento.entity';
import { UsuariosService } from '../usuarios/usuarios.service';
import { CreateReservaDto } from './dto/create-reserva.dto';
import { Reserva } from './entities/reserva.entity';

@Injectable()
export class ReservasService {
  constructor(
    @InjectRepository(Reserva)
    private readonly reservaRepository: Repository<Reserva>,
    private readonly eventosService: EventosService,
    private readonly usuariosService: UsuariosService,
  ) {}

  async create(
    createReservaDto: CreateReservaDto,
    usuarioId: number,
  ): Promise<Reserva> {
    const cantidadPersonas = createReservaDto.cantidadPersonas ?? 1;
    const evento = await this.eventosService.findOne(createReservaDto.eventoId);

    if (!evento.activo) {
      throw new BadRequestException(
        'El evento no está disponible para reservas',
      );
    }

    if (evento.cupos < cantidadPersonas) {
      throw new BadRequestException(
        `No hay suficientes cupos disponibles. Cupos restantes: ${evento.cupos}`,
      );
    }

    const usuario = await this.usuariosService.findOne(usuarioId);
    await this.eventosService.descontarCupos(evento, cantidadPersonas);

    const codigo = `RES-${Date.now()}-${Math.floor(Math.random() * 1000)}`;

    const reserva = this.reservaRepository.create({
      codigo,
      cantidadPersonas,
      estado: EstadoReserva.CONFIRMADA,
      evento,
      usuario,
    });

    return this.reservaRepository.save(reserva);
  }

  async findAll(): Promise<Reserva[]> {
    return this.reservaRepository.find({
      relations: { usuario: true, evento: true },
      order: { id: 'DESC' },
    });
  }

  async cancelar(id: number, user: AuthenticatedUser) {
    return this.reservaRepository.manager.transaction(async (manager) => {
      const reserva = await manager
        .getRepository(Reserva)
        .createQueryBuilder('reserva')
        .innerJoinAndSelect('reserva.usuario', 'usuario')
        .innerJoinAndSelect('reserva.evento', 'evento')
        .where('reserva.id = :id', { id })
        .setLock('pessimistic_write')
        .getOne();

      if (!reserva) {
        throw new NotFoundException('Reserva no encontrada');
      }

      if (reserva.usuario.id !== user.id && user.rol !== Rol.ADMIN) {
        throw new ForbiddenException(
          'No tienes permiso para cancelar esta reserva',
        );
      }

      if (reserva.estado === EstadoReserva.CANCELADA) {
        throw new BadRequestException(
          'La reserva ya fue cancelada',
        );
      }

      reserva.estado = EstadoReserva.CANCELADA;
      reserva.evento.cupos += reserva.cantidadPersonas;

      await manager.save(Evento, reserva.evento);
      await manager.save(Reserva, reserva);

      return {
        mensaje: 'Reserva cancelada correctamente',
        id: reserva.id,
        estado: reserva.estado,
        cuposRestaurados: reserva.cantidadPersonas,
        cuposDisponibles: reserva.evento.cupos,
      };
    });
  }
}